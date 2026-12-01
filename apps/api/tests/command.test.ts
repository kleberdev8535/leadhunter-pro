import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { api, registerAndLogin, resetDb } from "./helpers.js";
import { prisma } from "../src/lib/prisma.js";
import { parseBasic } from "../src/team/command.service.js";
import { generateMessagesParams, searchLeadsParams } from "../src/tasks/task.schemas.js";
import { writeMessages } from "../src/agents/workers/writer.worker.js";
import type { TaskContext } from "../src/tasks/task-context.js";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

describe("Comando em texto livre", () => {
  it("leitura básica entende quantidade, cidade, ramo, site e texto entre aspas", () => {
    const p = parseBasic('Preciso que prospecte 50 pizzarias de São Paulo sem site e envie mensagem no whatsapp: "Oi {empresa}, vi que vocês têm 10 anos em Santos!"');
    expect(p).toMatchObject({ action: "MISSION", quantity: 50, city: "São Paulo", state: "SP", niches: ["pizzarias"], website: "without", sendMessages: true });
    expect(p.templates).toEqual(["Oi {empresa}, vi que vocês têm 10 anos em Santos!"]);
    expect(parseBasic("Busque 30 bares em Feira de Santana/BA, mas não envie mensagem")).toMatchObject({ city: "Feira de Santana", state: "BA", quantity: 30, niches: ["bares"], sendMessages: false });
    expect(parseBasic("gere um relatório").action).toBe("REPORT");
    expect(parseBasic("mande mensagem para os leads do CRM").action).toBe("CRM_MESSAGES");
  });

  it("monta o plano sem executar nada e avisa o que falta", async () => {
    const { token } = await registerAndLogin();
    const r = await api().post("/api/office/command/plan").set(auth(token)).send({ prompt: "prospecte 10 bares e envie mensagem" }).expect(200);
    expect(r.body.usedAi).toBe(false);
    expect(r.body.missing).toHaveLength(2);
    expect(await prisma.agentTask.count()).toBe(0);
    expect(await prisma.outreachItem.count()).toBe(0);
  });

  it("a chave de IA fica criptografada e só o dono ou administrador altera", async () => {
    const o = await registerAndLogin();
    await api().post("/api/members").set(auth(o.token)).send({ name: "Vendedor", email: "v@teste.com", password: "SenhaForte1" }).expect(201);
    const v = (await api().post("/api/auth/login").send({ email: "v@teste.com", password: "SenhaForte1" }).expect(200)).body.accessToken;
    await api().put("/api/integrations/ai").set(auth(v)).send({ apiKey: "sk-ant-aaaaaaaaaaaaaaaaaaaaaaaa" }).expect(403);
    await api().delete("/api/integrations/ai").set(auth(v)).expect(403);
    expect((await api().get("/api/integrations/ai").set(auth(v)).expect(200)).body.configured).toBe(false);
  });

  it("aceita nicho personalizado sozinho, mas não busca sem nicho", () => {
    const base = { city: "Osasco", state: "SP", quantity: 5, niches: [] };
    expect(searchLeadsParams.safeParse({ ...base, customNiche: "food truck" }).success).toBe(true);
    expect(searchLeadsParams.safeParse(base).success).toBe(false);
  });

  it("alterna as versões, assina com quem pediu e guarda o lembrete do pedido", async () => {
    const { token, organizationId, userId } = await registerAndLogin();
    for (let i = 0; i < 3; i++) await api().post("/api/crm/leads").set(auth(token)).send({ companyName: `Casa ${i}`, phone: `(11) 98888-000${i}` }).expect(201);
    const parameters = generateMessagesParams.parse({
      kind: "INITIAL", freshOnly: true, templates: ["Versão A para {empresa}, {remetente}", "Versão B para {empresa}, {remetente}"],
      followUp: "Oi {empresa}, conseguiu ver?", senderName: "Rodrigo", autoSend: true, legalBasis: "LEGITIMATE_INTEREST",
    });
    const ctx = { organizationId, task: { id: userId, parameters, createdById: userId }, log: async () => {}, progress: async () => {} } as unknown as TaskContext;
    expect(await writeMessages(ctx)).toMatchObject({ scheduled: 3 });
    const items = await prisma.outreachItem.findMany();
    expect(new Set(items.map((i) => i.body!.slice(0, 8)))).toEqual(new Set(["Versão A", "Versão B"]));
    expect(items.every((i) => i.body!.includes("Rodrigo") && /SAIR/.test(i.body!))).toBe(true);
    expect(items.every((i) => /^Oi Casa \d, conseguiu ver\?/.test(i.followUpBody!))).toBe(true);
    // Quem já está na fila não entra de novo.
    expect(await writeMessages(ctx)).toMatchObject({ drafts: [], scheduled: 0 });
  });
});
