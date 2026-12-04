import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, registerAndLogin, resetDb } from "./helpers.js";
import { prisma } from "../src/lib/prisma.js";
import { domainEvents } from "../src/lib/domain-events.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { activeProvider, setProviderFactory, stopAll } from "../src/whatsapp/whatsapp.service.js";
import { dispatchDue, handleInbound } from "../src/whatsapp/messages.service.js";
import type { OutboundMedia, ProviderEvents } from "../src/whatsapp/provider.js";
import { tick } from "../src/automations/engine.js";
import { setAiEngine, classifyByKeywords, type AgentResponse, type RespondInput } from "../src/automations/ai.service.js";
import { fitWindow, waitUntil, toLocal } from "../src/automations/schedule.js";
import { renderTemplate } from "../src/automations/variables.js";

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));

let events: ProviderEvents;
let sentText: { to: string; body: string }[] = [];
let sentMedia: { to: string; media: OutboundMedia }[] = [];
setProviderFactory((_id, e) => {
  events = e;
  return {
    start: async () => e.onQr("QR"),
    sendText: async (to: string, body: string) => {
      sentText.push({ to, body });
      return randomUUID();
    },
    sendMedia: async (to: string, media: OutboundMedia) => {
      sentMedia.push({ to, media });
      return randomUUID();
    },
    checkNumbers: async (phones: string[]) => new Set(phones),
    logout: async () => {},
    stop: async () => {},
  };
});

// IA falsa: devolve a resposta programada pelo teste e guarda o que recebeu.
let aiReplies: Partial<AgentResponse>[] = [];
let aiCalls: RespondInput[] = [];
setAiEngine({
  respond: async (input) => {
    aiCalls.push(input);
    const r = aiReplies.shift() ?? {};
    return { reply: "Resposta da IA", intent: "OTHER", action: "continue", materialIds: [], reason: "teste", ...r } as AgentResponse;
  },
  classify: async ({ text }) => ({ intent: classifyByKeywords(text), reason: "palavras-chave", usedAi: false }),
});

beforeEach(async () => {
  await resetDb();
  sentText = [];
  sentMedia = [];
  aiReplies = [];
  aiCalls = [];
});
afterEach(() => stopAll());
afterAll(() => prisma.$disconnect());

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

async function setup() {
  const user = await registerAndLogin();
  const { organizationId, token } = user;
  await api().post("/api/whatsapp/connect").set(auth(token)).expect(200);
  await wait();
  events.onOpen({ phoneE164: "+5511900000000" });
  for (let i = 0; i < 100 && !(await prisma.whatsAppConnection.findFirst({ where: { organizationId, status: "CONNECTED" } })); i++) await wait(50);
  await prisma.organizationSettings.upsert({
    where: { organizationId },
    create: { organizationId, sendHourStart: 0, sendHourEnd: 24, sendWeekends: true },
    update: { sendHourStart: 0, sendHourEnd: 24, sendWeekends: true },
  });
  await prisma.aIConfiguration.create({ data: { organizationId, model: "templates", senderName: "Lucas", serviceOffered: "plaquinhas NFC" } });
  const pipeline = await api().get("/api/crm/pipeline").set(auth(token)).expect(200);
  const stage = (key: string) => (pipeline.body.stages as { id: string; key: string }[]).find((s) => s.key === key)!.id;
  return { ...user, stage };
}

let phoneSeq = 0;
async function newLead(token: string, extra: Record<string, unknown> = {}) {
  phoneSeq++;
  const r = await api().post("/api/crm/leads").set(auth(token)).send({ companyName: `Pizzaria ${phoneSeq}`, contactName: `Maria ${phoneSeq}`, phone: `(11) 97777-${String(1000 + phoneSeq)}`, ...extra }).expect(201);
  return r.body as { id: string; phoneE164: string };
}

const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data: { config } });
const edge = (source: string, target: string, handle = "out") => ({ id: `${source}-${handle}-${target}`, source, sourceHandle: handle, target });

async function createActive(token: string, name: string, graph: { nodes: unknown[]; edges: unknown[] }, settings: Record<string, unknown> = {}) {
  const created = await api().post("/api/automations").set(auth(token)).send({ name, graph }).expect(201);
  if (Object.keys(settings).length) await api().put(`/api/automations/${created.body.id}`).set(auth(token)).send({ settings }).expect(200);
  const act = await api().post(`/api/automations/${created.body.id}/activate`).set(auth(token));
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  return created.body.id as string;
}

/** Processa eventos, jobs e o despachante. travel = jobs desses tipos "chegam na hora" (simula o tempo passando). */
async function flush(travel: string[] = []) {
  for (let i = 0; i < 15; i++) {
    await domainEvents.drain();
    if (travel.length) await prisma.automationJob.updateMany({ where: { status: "PENDING", kind: { in: travel } }, data: { runAt: new Date(Date.now() - 1000) } });
    await prisma.whatsAppMessage.updateMany({ where: { status: "QUEUED" }, data: { sendAfter: new Date(Date.now() - 1000) } });
    const n = await tick();
    await dispatchDue(activeProvider);
    await domainEvents.drain();
    if (n === 0) break;
  }
}

async function reply(organizationId: string, phoneE164: string, body: string) {
  const conn = await prisma.whatsAppConnection.findFirstOrThrow({ where: { organizationId } });
  await handleInbound(organizationId, conn.id, { externalId: randomUUID(), fromE164: phoneE164, chatId: `${phoneE164.slice(1)}@s.whatsapp.net`, body, timestamp: new Date(), pushName: "Cliente" });
  await domainEvents.drain();
}

const runOf = (leadId: string) => prisma.automationRun.findFirstOrThrow({ where: { leadId }, orderBy: { startedAt: "desc" } });

describe("automações: construtor e validação", () => {
  it("cria, salva, reabre com a mesma estrutura, valida, duplica e exclui", async () => {
    const { token, stage } = await setup();
    const created = await api().post("/api/automations").set(auth(token)).send({ name: "Funil pizzarias" }).expect(201);
    const id = created.body.id;
    expect(created.body.status).toBe("DRAFT");

    // Sem gatilho: não ativa e explica.
    const bad = await api().post(`/api/automations/${id}/activate`).set(auth(token)).expect(422);
    expect(JSON.stringify(bad.body.error.details)).toMatch(/gatilho/);

    const graph = {
      nodes: [
        { ...node("t", "trigger.lead_created"), position: { x: 10, y: 20 } },
        { ...node("m", "message.text", { text: "Olá {{nome}}" }), position: { x: 300, y: 20 } },
        { ...node("c", "control.condition", { subject: "stage", stageId: stage("new") }), position: { x: 600, y: 20 } },
      ],
      edges: [edge("t", "m"), edge("m", "c")],
    };
    await api().put(`/api/automations/${id}`).set(auth(token)).send({ graph, settings: { maxMessagesPerRun: 10 } }).expect(200);
    const reopened = await api().get(`/api/automations/${id}`).set(auth(token)).expect(200);
    expect(reopened.body.graph.nodes).toEqual(graph.nodes);
    expect(reopened.body.graph.edges).toEqual(graph.edges);
    expect(reopened.body.settings.maxMessagesPerRun).toBe(10);

    // Condição sem nenhum caminho conectado é erro.
    const v = await api().get(`/api/automations/${id}/validate`).set(auth(token)).expect(200);
    expect(v.body.issues.some((i: { message: string; severity: string }) => i.severity === "error" && /conecte pelo menos um/.test(i.message))).toBe(true);

    // Mídia inexistente e saída com duas conexões também são barradas.
    graph.nodes.push(node("img", "message.image", { mediaId: randomUUID() }), node("x", "crm.note", { text: "a" }));
    graph.edges.push(edge("c", "img", "true"), edge("c", "x", "true"));
    await api().put(`/api/automations/${id}`).set(auth(token)).send({ graph }).expect(200);
    const v2 = await api().get(`/api/automations/${id}/validate`).set(auth(token)).expect(200);
    const msgs = v2.body.issues.map((i: { message: string }) => i.message).join("\n");
    expect(msgs).toMatch(/arquivo da biblioteca que não existe/);
    expect(msgs).toMatch(/mais de uma conexão/);

    const dup = await api().post(`/api/automations/${id}/duplicate`).set(auth(token)).expect(201);
    expect(dup.body.name).toBe("Funil pizzarias (cópia)");
    expect(dup.body.graph.nodes).toHaveLength(5);

    await api().delete(`/api/automations/${id}`).set(auth(token)).expect(204);
    const list = await api().get("/api/automations").set(auth(token)).expect(200);
    expect(list.body.map((a: { id: string }) => a.id)).toEqual([dup.body.id]);
  });

  it("isola automações e arquivos entre empresas", async () => {
    const a = await setup();
    const b = await registerAndLogin();
    const up = await api().post("/api/media?name=logo.png").set(auth(a.token)).set("Content-Type", "image/png").send(PNG).expect(201);
    await api().get(`/api/media/${up.body.id}/content`).set(auth(a.token)).expect(200);
    await api().get(`/api/media/${up.body.id}/content`).set(auth(b.token)).expect(404);
    const created = await api().post("/api/automations").set(auth(a.token)).send({ name: "Só da A" }).expect(201);
    await api().get(`/api/automations/${created.body.id}`).set(auth(b.token)).expect(404);
    // Formato não aceito pelo WhatsApp é recusado.
    await api().post("/api/media?name=x.exe").set(auth(a.token)).set("Content-Type", "application/x-msdownload").send(Buffer.from("MZ")).expect(400);
  });
});

describe("automações: motor de execução", () => {
  async function funnel(token: string, stage: (k: string) => string) {
    const img = await api().post("/api/media?name=cardapio.png").set(auth(token)).set("Content-Type", "image/png").send(PNG).expect(201);
    return createActive(token, "Boas-vindas", {
      nodes: [
        node("t", "trigger.lead_created"),
        node("m1", "message.text", { text: "Olá, {{primeiro_nome}}! Aqui é {{remetente}}." }),
        node("m2", "message.image", { mediaId: img.body.id, caption: "Nosso material" }),
        node("w", "control.wait", { mode: "duration", amount: 2, unit: "hours", interruptOnReply: true }),
        node("f", "message.text", { text: "Conseguiu ver, {{primeiro_nome}}?" }),
        node("s", "crm.stage", { stageId: stage("negotiation") }),
        node("e", "control.end", { outcome: "completed" }),
      ],
      edges: [edge("t", "m1"), edge("m1", "m2"), edge("m2", "w"), edge("w", "f", "done"), edge("w", "s", "replied"), edge("s", "e")],
    });
  }

  it("lead novo → texto + imagem → espera persistida → follow-up quando o prazo vence", async () => {
    const { token, stage } = await setup();
    await funnel(token, stage);
    const lead = await newLead(token);
    await flush();

    expect(sentText.map((s) => s.body)).toEqual([`Olá, Maria! Aqui é Lucas.`]);
    expect(sentMedia).toHaveLength(1);
    expect(sentMedia[0]!.media).toMatchObject({ kind: "IMAGE", caption: "Nosso material", mimeType: "image/png" });

    // A espera de 2h é uma linha no banco (sobrevive a reinício), não um timer em memória.
    let run = await runOf(lead.id);
    expect(run.status).toBe("WAITING");
    expect(run.waitingFor).toBe("TIMER");
    const job = await prisma.automationJob.findFirstOrThrow({ where: { runId: run.id, kind: "TIMEOUT", status: "PENDING" } });
    expect(job.runAt.getTime() - Date.now()).toBeGreaterThan(1.9 * 3_600_000);
    await flush(); // ainda não venceu
    expect(sentText).toHaveLength(1);

    // "Reinício": nada em memória importa; quando o horário chega, o job retoma a execução.
    await flush(["TIMEOUT"]);
    expect(sentText.map((s) => s.body)).toEqual([`Olá, Maria! Aqui é Lucas.`, "Conseguiu ver, Maria?"]);
    run = await runOf(lead.id);
    expect(run.status).toBe("COMPLETED");
    const steps = await prisma.automationStep.findMany({ where: { runId: run.id }, orderBy: { startedAt: "asc" } });
    expect(steps.map((s) => s.label)).toEqual(
      expect.arrayContaining(["Lead entrou no fluxo: Novo lead cadastrado", "Mensagem enviada", "Imagem enviada", "Espera concluída"]),
    );
    expect(steps.every((s) => s.status !== "RUNNING")).toBe(true);
    // Mensagens ficam marcadas com a execução (aparecem na linha do tempo e na Central).
    expect(await prisma.whatsAppMessage.count({ where: { automationRunId: run.id, status: "SENT" } })).toBe(3);
  });

  it("resposta durante a espera interrompe o follow-up e segue pelo caminho 'respondeu'", async () => {
    const { token, stage, organizationId } = await setup();
    await funnel(token, stage);
    const lead = await newLead(token);
    await flush();
    expect(sentText).toHaveLength(1);

    await reply(organizationId, lead.phoneE164, "Oi! Gostei, quero saber mais");
    await flush(["REPLY"]);

    const run = await runOf(lead.id);
    expect(run.status).toBe("COMPLETED");
    const l = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { stage: true } });
    expect(l.stage.key).toBe("negotiation");
    // O prazo de 2h vencer depois não faz nada: o follow-up não sai.
    await flush(["TIMEOUT"]);
    expect(sentText.map((s) => s.body)).not.toContain("Conseguiu ver, Maria?");
    const labels = (await prisma.automationStep.findMany({ where: { runId: run.id } })).map((s) => s.label);
    expect(labels).toContain("Cliente respondeu durante a espera — espera interrompida");
  });

  it("caminhos por palavra-chave: espera a resposta e segue pelo caminho da palavra que o cliente usou", async () => {
    const { token, organizationId } = await setup();
    await createActive(token, "Dúvidas", {
      nodes: [
        node("t", "trigger.lead_created"),
        node("m1", "message.text", { text: "Oi! Qual sua dúvida?" }),
        node("r", "control.reply_router", {
          routes: [
            { id: "r1", label: "Preço", keywords: ["preço", "valor"] },
            { id: "r2", label: "Entrega", keywords: ["entrega", "frete"] },
          ],
          replyTimeoutHours: 24,
        }),
        node("p", "message.text", { text: "O valor é R$ 99." }),
        node("d", "message.text", { text: "Entregamos em 3 dias." }),
        node("o", "message.text", { text: "Não entendi, pode repetir?" }),
      ],
      edges: [edge("t", "m1"), edge("m1", "r"), edge("r", "p", "r1"), edge("r", "d", "r2"), edge("r", "o", "other")],
    });
    const lead = await newLead(token);
    await flush();
    expect(sentText.map((s) => s.body)).toEqual(["Oi! Qual sua dúvida?"]);
    let run = await runOf(lead.id);
    expect(run.status).toBe("WAITING");
    expect(run.waitingFor).toBe("REPLY");

    // "Preco" sem acento e com maiúscula também vale.
    await reply(organizationId, lead.phoneE164, "Quero saber o PRECO");
    await flush(["REPLY"]);
    expect(sentText.map((s) => s.body)).toEqual(["Oi! Qual sua dúvida?", "O valor é R$ 99."]);
    run = await runOf(lead.id);
    expect(run.status).toBe("COMPLETED");
    const labels = (await prisma.automationStep.findMany({ where: { runId: run.id } })).map((s) => s.label);
    expect(labels).toContain('Cliente falou "preco": caminho Preço');
  });

  it("a mensagem que disparou o gatilho não conta como resposta depois que a automação falou", async () => {
    const { token, organizationId } = await setup();
    await createActive(token, "Anúncio", {
      nodes: [
        node("t", "trigger.message_received", { keywords: ["vim pelo anuncio"], match: "contains" }),
        node("m1", "message.text", { text: "Oi! O que mais te incomoda? 1 ou 2" }),
        node("r", "control.reply_router", { routes: [{ id: "r1", label: "Um", keywords: ["1"] }], replyTimeoutHours: 24 }),
        node("um", "message.text", { text: "Caminho um" }),
        node("o", "message.text", { text: "Outra coisa" }),
      ],
      edges: [edge("t", "m1"), edge("m1", "r"), edge("r", "um", "r1"), edge("r", "o", "other")],
    });
    const lead = await newLead(token);
    await reply(organizationId, lead.phoneE164, "Vim pelo anuncio");
    await flush();
    // Esperou: não usou "Vim pelo anuncio" como resposta à pergunta.
    expect(sentText.map((s) => s.body)).toEqual(["Oi! O que mais te incomoda? 1 ou 2"]);
    let run = await runOf(lead.id);
    expect(run.status).toBe("WAITING");
    expect(run.waitingFor).toBe("REPLY");

    await reply(organizationId, lead.phoneE164, "1");
    await flush(["REPLY"]);
    expect(sentText.map((s) => s.body)).toEqual(["Oi! O que mais te incomoda? 1 ou 2", "Caminho um"]);
    run = await runOf(lead.id);
    expect(run.status).toBe("COMPLETED");
  });

  it("cliente que escreveu é atendido mesmo com o limite diário de prospecção esgotado", async () => {
    const { token, organizationId } = await setup();
    await prisma.organizationSettings.update({ where: { organizationId }, data: { dailyMessageLimit: 1 } });
    await createActive(token, "Anúncio", {
      nodes: [
        node("t", "trigger.message_received", { keywords: ["vim pelo anuncio"], match: "contains" }),
        node("m1", "message.text", { text: "Oi!" }),
        node("m2", "message.text", { text: "Tudo bem?" }),
        node("m3", "message.text", { text: "Me conta o que te trouxe aqui" }),
      ],
      edges: [edge("t", "m1"), edge("m1", "m2"), edge("m2", "m3")],
    }, { allowReentry: true });
    for (const _ of [1, 2]) {
      const lead = await newLead(token);
      await reply(organizationId, lead.phoneE164, "Vim pelo anuncio");
      await flush();
      expect((await runOf(lead.id)).status).toBe("COMPLETED");
    }
    expect(sentText).toHaveLength(6);
  });

  it("várias mensagens seguidas de um contato novo: um cadastro, uma execução, nada perdido", async () => {
    const { token, organizationId } = await setup();
    await createActive(token, "Anúncio", {
      nodes: [
        node("t", "trigger.message_received", { keywords: ["vim pelo anuncio"], match: "contains" }),
        node("m1", "message.text", { text: "Oi! Que bom que você chamou" }),
        node("r", "control.reply_router", { routes: [{ id: "a", label: "A", keywords: ["firmeza"] }], replyTimeoutHours: 24 }),
        node("ma", "message.text", { text: "Entendi" }),
      ],
      edges: [edge("t", "m1"), edge("m1", "r"), edge("r", "ma", "a")],
    }, { allowReentry: true });
    const phone = "+5511966665555";
    const msg = (body: string) => ({ externalId: randomUUID(), fromE164: phone, chatId: "5511966665555@s.whatsapp.net", body, timestamp: new Date(), pushName: "João" });
    // Chegam juntas, como no WhatsApp (sem esperar uma terminar).
    events.onMessage(msg("Oi"));
    events.onMessage(msg("Vim pelo anuncio"));
    events.onMessage(msg("Vim pelo anuncio, quero saber mais"));
    for (let i = 0; i < 100 && (await prisma.whatsAppMessage.count({ where: { organizationId, direction: "INBOUND" } })) < 3; i++) await wait(50);
    await wait(100);
    await flush();
    expect(await prisma.whatsAppMessage.count({ where: { organizationId, direction: "INBOUND" } })).toBe(3);
    const leads = await prisma.lead.findMany({ where: { organizationId, phoneE164: phone } });
    expect(leads).toHaveLength(1);
    expect(await prisma.automationRun.count({ where: { leadId: leads[0]!.id } })).toBe(1);
    expect(sentText.map((s) => s.body)).toEqual(["Oi! Que bom que você chamou"]);
    expect((await runOf(leads[0]!.id)).status).toBe("WAITING");
  });

  it("contato com lead excluído do CRM que volta a escrever é recadastrado e atendido", async () => {
    const { token, organizationId } = await setup();
    await createActive(token, "Anúncio", {
      nodes: [node("t", "trigger.message_received", { keywords: ["vim pelo anuncio"], match: "contains" }), node("m1", "message.text", { text: "Oi de novo!" })],
      edges: [edge("t", "m1")],
    }, { allowReentry: true });
    const lead = await newLead(token);
    await reply(organizationId, lead.phoneE164, "Vim pelo anuncio");
    await flush();
    await prisma.lead.delete({ where: { id: lead.id } });
    expect(await prisma.whatsAppConversation.count({ where: { organizationId, leadId: null } })).toBe(1);

    await reply(organizationId, lead.phoneE164, "Vim pelo anuncio");
    await flush();
    const again = await prisma.lead.findFirstOrThrow({ where: { organizationId, phoneE164: lead.phoneE164, deletedAt: null } });
    expect((await prisma.whatsAppConversation.findFirstOrThrow({ where: { organizationId } })).leadId).toBe(again.id);
    expect(sentText.map((s) => s.body)).toEqual(["Oi de novo!", "Oi de novo!"]);
  });

  it("venda ganha: a automação de rastreio assume, espera o código e manda para o cliente", async () => {
    const { token, organizationId, stage } = await setup();
    await prisma.customFieldDefinition.create({ data: { organizationId, key: "codigo_rastreio", label: "Código de rastreio", type: "TEXT" } });
    await createActive(token, "Vendas", {
      nodes: [
        node("t", "trigger.lead_created"),
        node("m1", "message.text", { text: "Aqui está o link" }),
        node("r", "control.reply_router", { routes: [{ id: "feito", label: "Fez o pedido", keywords: ["fiz o pedido"] }], replyTimeoutHours: 3 }),
        node("ok", "message.text", { text: "Pedido registrado!" }),
        node("won", "crm.stage", { stageId: stage("won") }),
      ],
      edges: [edge("t", "m1"), edge("m1", "r"), edge("r", "ok", "feito"), edge("ok", "won")],
    });
    await createActive(token, "Rastreio", {
      nodes: [
        node("t", "trigger.stage_changed", { stageId: stage("won") }),
        node("m1", "message.text", { text: "Pedido confirmado! Já te mando o rastreio." }),
        node("c", "control.condition", { subject: "custom_field", fieldKey: "codigo_rastreio", operator: "neq", value: "" }),
        node("w", "control.wait", { mode: "duration", amount: 2, unit: "hours", interruptOnReply: false }),
        node("code", "message.text", { text: "Seu código: {{campo.codigo_rastreio}}" }),
      ],
      edges: [edge("t", "m1"), edge("m1", "c"), edge("c", "code", "true"), edge("c", "w", "false"), edge("w", "c", "done")],
    }, { whenLeadBusy: "replace", stopOnHumanReply: false, allowReentry: true });

    const lead = await newLead(token);
    await flush();
    await reply(organizationId, lead.phoneE164, "Pronto, fiz o pedido");
    await flush(["REPLY"]);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).stageId).toBe(stage("won"));
    const runs = await prisma.automationRun.findMany({ where: { leadId: lead.id }, orderBy: { startedAt: "asc" }, include: { automation: { select: { name: true } } } });
    expect(runs.map((r) => [r.automation.name, r.status])).toEqual([["Vendas", runs[0]!.status === "COMPLETED" ? "COMPLETED" : "CANCELLED"], ["Rastreio", "WAITING"]]);
    expect(sentText.map((s) => s.body)).toEqual(["Aqui está o link", "Pedido registrado!", "Pedido confirmado! Já te mando o rastreio."]);

    // Sem código ainda: continua esperando.
    await flush(["TIMEOUT"]);
    expect(sentText).toHaveLength(3);
    await prisma.lead.update({ where: { id: lead.id }, data: { customFields: { codigo_rastreio: "AB123456789BR" } } });
    await flush(["TIMEOUT"]);
    expect(sentText.at(-1)!.body).toBe("Seu código: AB123456789BR");
    expect((await runOf(lead.id)).status).toBe("COMPLETED");
  });

  it("esperar resposta ignora o que o cliente escreveu antes da última mensagem da automação", async () => {
    const { token, organizationId } = await setup();
    await createActive(token, "Relato", {
      nodes: [
        node("t", "trigger.lead_created"),
        node("m1", "message.text", { text: "Me conta o que acontece" }),
        node("w", "control.wait", { mode: "duration", amount: 1, unit: "minutes", interruptOnReply: false }),
        node("m2", "message.text", { text: "Assiste o vídeo e me fala" }),
        node("r", "control.reply_router", { routes: [{ id: "p", label: "Preço", keywords: ["preco"] }, { id: "g", label: "Gostei", keywords: ["gostei"] }], replyTimeoutHours: 24 }),
        node("mp", "message.text", { text: "Preço" }),
        node("mg", "message.text", { text: "Que bom!" }),
      ],
      edges: [edge("t", "m1"), edge("m1", "w"), edge("w", "m2", "done"), edge("m2", "r"), edge("r", "mp", "p"), edge("r", "mg", "g")],
    });
    const lead = await newLead(token);
    await flush();
    // Escreveu durante a espera, antes da 2ª mensagem: não é resposta a ela.
    await reply(organizationId, lead.phoneE164, "faz tempo, e o preco?");
    await prisma.automationJob.updateMany({ where: { nodeId: "w", kind: "TIMEOUT", status: "PENDING" }, data: { runAt: new Date(Date.now() - 1000) } });
    await flush();
    expect(sentText.map((s) => s.body)).toEqual(["Me conta o que acontece", "Assiste o vídeo e me fala"]);
    expect((await runOf(lead.id)).status).toBe("WAITING");

    await reply(organizationId, lead.phoneE164, "Gostei");
    await flush(["REPLY"]);
    expect(sentText.map((s) => s.body)).toEqual(["Me conta o que acontece", "Assiste o vídeo e me fala", "Que bom!"]);
  });

  it("caminhos logo após o gatilho leem a própria mensagem que disparou", async () => {
    const { token, organizationId } = await setup();
    await createActive(token, "Direto", {
      nodes: [
        node("t", "trigger.message_received", { keywords: [], match: "contains" }),
        node("r", "control.reply_router", { routes: [{ id: "r1", label: "Preço", keywords: ["preco"] }], replyTimeoutHours: 24 }),
        node("p", "message.text", { text: "Custa R$ 99" }),
        node("o", "message.text", { text: "Outra coisa" }),
      ],
      edges: [edge("t", "r"), edge("r", "p", "r1"), edge("r", "o", "other")],
    });
    const lead = await newLead(token);
    await reply(organizationId, lead.phoneE164, "Qual o preço?");
    await flush();
    expect(sentText.map((s) => s.body)).toEqual(["Custa R$ 99"]);
  });

  it("condição e divisão de caminhos seguem a ramificação certa", async () => {
    const { token } = await setup();
    const vip = await api().post("/api/crm/tags").set(auth(token)).send({ name: "VIP", color: "#ff0000" }).expect(201);
    await createActive(token, "Ramos", {
      nodes: [
        node("t", "trigger.lead_created"),
        node("c", "control.condition", { subject: "tag", tagId: vip.body.id }),
        node("yes", "message.text", { text: "Oi VIP" }),
        node("sp", "control.split", { paths: [{ id: "a", label: "A", weight: 1 }, { id: "b", label: "B", weight: 1 }] }),
        node("a", "crm.note", { text: "caminho A" }),
        node("b", "crm.note", { text: "caminho B" }),
      ],
      edges: [edge("t", "c"), edge("c", "yes", "true"), edge("c", "sp", "false"), edge("sp", "a", "a"), edge("sp", "b", "b")],
    });
    const l1 = await newLead(token, { tagIds: [vip.body.id] });
    const l2 = await newLead(token);
    await flush();
    expect(sentText.map((s) => s.body)).toEqual(["Oi VIP"]);
    const notes = await prisma.leadNote.findMany({ where: { leadId: l2.id } });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toMatch(/caminho [AB]/);
    expect((await runOf(l1.id)).status).toBe("COMPLETED");
  });

  it("agente de IA atende o primeiro contato com histórico e conclui movendo o CRM", async () => {
    const { token, organizationId } = await setup();
    await prisma.integration.create({ data: { organizationId, provider: "AI_ANTHROPIC", status: "VALID", encryptedCredentials: encryptSecret("sk-ant-teste-0000000000000000"), credentialHint: "…0000" } });
    const agents = await api().get("/api/automations/agents").set(auth(token)).expect(200);
    const sales = agents.body.find((a: { role: string }) => a.role === "SALES");
    await api().patch(`/api/automations/agents/${sales.id}`).set(auth(token)).send({ knowledgeBase: "Plaquinha NFC custa R$ 89." }).expect(200);
    await createActive(token, "Atendimento IA", {
      nodes: [
        node("t", "trigger.first_message", { createLead: true }),
        node("ai", "ai.sales", { agentId: sales.id, objective: "Vender a plaquinha", maxMessages: 5 }),
        node("won", "crm.converted"),
        node("h", "control.handoff", { createTask: true }),
      ],
      edges: [edge("t", "ai"), edge("ai", "won", "success"), edge("ai", "h", "handoff")],
    });

    // Contato desconhecido escreve: vira lead e a IA responde à própria mensagem que iniciou o fluxo.
    aiReplies.push({ reply: "Oi! A plaquinha custa R$ 89. Quer uma?", intent: "QUESTION", action: "continue" });
    await reply(organizationId, "+5511955554444", "Quanto custa a plaquinha?");
    await flush(["REPLY"]);
    const lead = await prisma.lead.findFirstOrThrow({ where: { organizationId, phoneE164: "+5511955554444" } });
    expect(lead.consentBasis).toBe("CONSENT");
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0]!.agent.knowledgeBase).toContain("R$ 89");
    expect(aiCalls[0]!.history.map((h) => h.body)).toContain("Quanto custa a plaquinha?");
    expect(sentText.map((s) => s.body)).toEqual(["Oi! A plaquinha custa R$ 89. Quer uma?"]);
    expect((await runOf(lead.id)).status).toBe("WAITING");

    aiReplies.push({ reply: "Perfeito, vou separar a sua!", intent: "READY_TO_BUY", action: "success" });
    await reply(organizationId, "+5511955554444", "Quero comprar");
    await flush(["REPLY"]);
    expect(aiCalls[1]!.history.map((h) => h.body)).toEqual(expect.arrayContaining(["Quanto custa a plaquinha?", "Oi! A plaquinha custa R$ 89. Quer uma?", "Quero comprar"]));
    expect(sentText.at(-1)!.body).toBe("Perfeito, vou separar a sua!");
    const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { stage: true } });
    expect(after.stage.kind).toBe("WON");
    const run = await runOf(lead.id);
    expect(run.status).toBe("COMPLETED");
    expect((run.context as { intent?: string }).intent).toBe("READY_TO_BUY");
  });

  it("descadastro e atendimento humano encerram a automação; um contato fica em uma execução por vez", async () => {
    const { token, stage, organizationId } = await setup();
    await funnel(token, stage);
    // Segunda automação com o mesmo gatilho: o lead não entra em duas ao mesmo tempo.
    await createActive(token, "Concorrente", { nodes: [node("t", "trigger.lead_created"), node("m", "message.text", { text: "Outra" })], edges: [edge("t", "m")] });
    const a = await newLead(token);
    const b = await newLead(token);
    await flush();
    expect(await prisma.automationRun.count({ where: { leadId: a.id } })).toBe(1);
    // O mesmo evento repetido não cria outra execução.
    domainEvents.emit("lead.created", { organizationId, leadId: a.id, source: "MANUAL" });
    await flush();
    expect(await prisma.automationRun.count({ where: { leadId: a.id } })).toBe(1);

    await reply(organizationId, a.phoneE164, "SAIR");
    await flush(["REPLY"]);
    const ra = await runOf(a.id);
    expect(ra.status).toBe("CANCELLED");
    expect(ra.outcome).toBe("opted_out");

    await api().post("/api/whatsapp/messages").set(auth(token)).send({ leadId: b.id, body: "Oi, aqui é o Lucas pessoalmente", idempotencyKey: randomUUID() }).expect(201);
    await flush();
    const rb = await runOf(b.id);
    expect(rb.status).toBe("CANCELLED");
    expect(rb.outcome).toBe("human_took_over");
    await flush(["TIMEOUT"]);
    expect(sentText.filter((s) => s.body.startsWith("Conseguiu ver"))).toHaveLength(0);
  });

  it("falha permanente para a execução com o motivo e pode ser tentada de novo", async () => {
    const { token, organizationId } = await setup();
    const id = await createActive(token, "Sem telefone", { nodes: [node("t", "trigger.lead_created", { requireWhatsapp: false }), node("m", "message.text", { text: "Oi" })], edges: [edge("t", "m")] });
    const r = await api().post("/api/crm/leads").set(auth(token)).send({ companyName: "Sem fone" }).expect(201);
    await flush();
    const run = await runOf(r.body.id);
    expect(run.status).toBe("FAILED");
    expect(run.error).toMatch(/telefone/);
    await prisma.lead.update({ where: { id: r.body.id }, data: { phone: "(11) 96666-1234", phoneE164: "+5511966661234" } });
    await api().post(`/api/automations/runs/${run.id}/retry`).set(auth(token)).expect(200);
    await flush();
    expect((await runOf(r.body.id)).status).toBe("COMPLETED");
    expect(sentText.map((s) => s.to)).toEqual(["+5511966661234"]);
    const detail = await api().get(`/api/automations/runs/${run.id}`).set(auth(token)).expect(200);
    expect(detail.body.steps.some((s: { status: string }) => s.status === "FAILED")).toBe(true);
    expect(detail.body.messages).toHaveLength(1);
    const overview = await api().get("/api/automations/runs/overview").set(auth(token)).expect(200);
    expect(overview.body.messagesSent).toBe(1);
    void id;
    void organizationId;
  });

  it("pausar congela as execuções e testar roda o rascunho só para o lead escolhido", async () => {
    const { token } = await setup();
    const id = await createActive(token, "Pausável", { nodes: [node("t", "trigger.lead_created"), node("w", "control.wait", { amount: 1, unit: "minutes" }), node("m", "message.text", { text: "Depois da pausa" })], edges: [edge("t", "w"), edge("w", "m", "done")] });
    const lead = await newLead(token);
    await flush();
    await api().post(`/api/automations/${id}/pause`).set(auth(token)).expect(200);
    await flush(["TIMEOUT"]);
    expect(sentText).toHaveLength(0);
    await api().post(`/api/automations/${id}/activate`).set(auth(token)).expect(200);
    await flush(["TIMEOUT"]);
    expect(sentText.map((s) => s.body)).toEqual(["Depois da pausa"]);

    // Teste: rascunho alterado roda para um lead, sem publicar e sem afetar a versão ativa.
    const draft = await api().get(`/api/automations/${id}`).set(auth(token)).expect(200);
    const graph = draft.body.graph;
    graph.nodes.find((n: { id: string }) => n.id === "m").data.config.text = "Versão de teste";
    await api().put(`/api/automations/${id}`).set(auth(token)).send({ graph }).expect(200);
    expect((await api().get(`/api/automations/${id}`).set(auth(token))).body.hasUnpublishedChanges).toBe(true);
    const t = await api().post(`/api/automations/${id}/test`).set(auth(token)).send({ leadId: lead.id }).expect(201);
    await flush(["TIMEOUT"]);
    expect(sentText.at(-1)!.body).toBe("Versão de teste");
    const testRun = await prisma.automationRun.findUniqueOrThrow({ where: { id: t.body.runId } });
    expect(testRun.isTest).toBe(true);
    expect(testRun.status).toBe("COMPLETED");
  });
});

describe("automações: utilitários", () => {
  it("preenche variáveis e limpa pontuação de variáveis vazias", () => {
    const ctx = { lead: { companyName: "Cantina", contactName: null, phone: null, email: null, city: null, niche: null, customFields: { produto: "NFC" } }, senderName: "Lucas" };
    expect(renderTemplate("Olá, {{nome}}! Sobre {{produto}}.", ctx)).toBe("Olá, Cantina! Sobre NFC.");
    expect(renderTemplate("Olá {{cidade}}, tudo bem?", ctx)).toBe("Olá, tudo bem?");
  });

  it("calcula esperas respeitando janela e dias da semana no fuso de Brasília", () => {
    // Sábado 2026-12-05 20:00 em Brasília (23:00 UTC).
    const sat = new Date("2026-12-05T23:00:00Z");
    const fit = toLocal(fitWindow(sat, { weekdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 18 }));
    expect([fit.weekday, fit.hour, fit.minute]).toEqual([1, 9, 0]); // segunda 9h
    const until = toLocal(waitUntil({ mode: "until_time", time: "14:30" }, sat));
    expect([until.day, until.hour, until.minute]).toEqual([6, 14, 30]);
    const d = waitUntil({ amount: 2, unit: "hours" }, sat);
    expect(d.getTime() - sat.getTime()).toBe(2 * 3_600_000);
  });
});
