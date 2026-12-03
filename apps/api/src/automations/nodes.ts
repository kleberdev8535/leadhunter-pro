import { createHash } from "node:crypto";
import type { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { domainEvents } from "../lib/domain-events.js";
import { officeEvents } from "../office/events/office-events.js";
import { moveLead } from "../modules/crm/crm.service.js";
import { INTENT_VALUES, type Intent } from "./catalog.js";
import { PermanentError } from "./errors.js";
import { queueAutomationMessage, type AutoMessage } from "./messaging.js";
import { ai, conversationHistory } from "./ai.service.js";
import { loadVarContext, renderTemplate } from "./variables.js";
import { UNIT_MS, waitUntil } from "./schedule.js";
import {
  cfgBool,
  cfgList,
  cfgNumber,
  cfgString,
  lastInbound,
  listenFromLastOutbound,
  markHandled,
  normalize,
  pendingInbound,
  type ExecContext,
  type InboundMessage,
  type NodeHandler,
  type NodeResult,
} from "./runtime.js";

const next = (handle: string, output?: Prisma.InputJsonObject, label?: string): NodeResult => ({ type: "next", handle, output, label });

async function vars(ec: ExecContext) {
  const last = await lastInbound(ec.run);
  const v = await loadVarContext(ec.run.organizationId, ec.run.leadId, last?.body);
  if (!v) throw new PermanentError("O lead foi excluído.", "lead_deleted");
  return v;
}

async function send(ec: ExecContext, msg: AutoMessage, suffix = "") {
  const r = await queueAutomationMessage(ec.run, ec.settings, msg, `${ec.stepKey}${suffix}`);
  ec.ctx.lastOutboundAt = new Date().toISOString();
  return r;
}

async function asset(ec: ExecContext) {
  const id = cfgString(ec.cfg, "mediaId");
  const a = id ? await prisma.mediaAsset.findFirst({ where: { id, organizationId: ec.run.organizationId, deletedAt: null }, select: { id: true, name: true, kind: true } }) : null;
  if (!a) throw new PermanentError("O arquivo deste módulo foi excluído da biblioteca de mídia.");
  return a;
}

// ───────────── Mensagens ─────────────

const textMessage: NodeHandler = {
  async execute(ec) {
    const body = renderTemplate(cfgString(ec.cfg, "text"), await vars(ec));
    if (!body) throw new PermanentError("A mensagem ficou vazia depois de preencher as variáveis.");
    const { messageId } = await send(ec, { kind: "TEXT", body });
    return next("out", { messageId, text: body }, "Mensagem enviada");
  },
};

function mediaMessage(kind: "IMAGE" | "VIDEO" | "DOCUMENT", word: string): NodeHandler {
  return {
    async execute(ec) {
      const a = await asset(ec);
      const caption = renderTemplate(cfgString(ec.cfg, "caption"), await vars(ec));
      const { messageId } = await send(ec, { kind, body: caption || `[${word}: ${a.name}]`, mediaAssetId: a.id, meta: { caption } });
      return next("out", { messageId, file: a.name, caption }, `${word} enviad${word === "Imagem" ? "a" : "o"}`);
    },
  };
}

const audioMessage: NodeHandler = {
  async execute(ec) {
    const a = await asset(ec);
    const asVoice = cfgBool(ec.cfg, "asVoice", true);
    const { messageId } = await send(ec, { kind: "AUDIO", body: `[Áudio: ${a.name}]`, mediaAssetId: a.id, meta: { asVoice } });
    return next("out", { messageId, file: a.name }, "Áudio enviado");
  },
};

const locationMessage: NodeHandler = {
  async execute(ec) {
    const latitude = cfgNumber(ec.cfg, "latitude", NaN);
    const longitude = cfgNumber(ec.cfg, "longitude", NaN);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new PermanentError("Informe latitude e longitude.");
    const name = cfgString(ec.cfg, "name");
    const address = cfgString(ec.cfg, "address");
    const { messageId } = await send(ec, { kind: "LOCATION", body: `[Localização${name ? `: ${name}` : ""}]`, meta: { latitude, longitude, name, address } });
    return next("out", { messageId, latitude, longitude }, "Localização enviada");
  },
};

const dynamicMessage: NodeHandler = {
  async execute(ec) {
    const variants = cfgList(ec.cfg, "variants").map((v) => v.trim()).filter(Boolean);
    if (!variants.length) throw new PermanentError("Escreva ao menos uma versão da mensagem.");
    const pick = variants[stableIndex(`${ec.run.id}:${ec.node.id}:${ec.ctx.steps ?? 0}`, variants.length)]!;
    const fallback = cfgString(ec.cfg, "fallbackName");
    const body = renderTemplate(pick, await vars(ec), fallback ? { nome: fallback, primeiro_nome: fallback } : {});
    const { messageId } = await send(ec, { kind: "TEXT", body });
    return next("out", { messageId, text: body, variant: variants.indexOf(pick) + 1 }, "Mensagem enviada");
  },
};

/** Sorteio estável: a mesma execução repete a mesma escolha se o passo for tentado de novo. */
function stableIndex(seed: string, n: number) {
  return createHash("sha256").update(seed).digest().readUInt32BE(0) % n;
}

// ───────────── Inteligência artificial ─────────────

function conversationAgent(role: string): NodeHandler {
  const timeout = (ec: ExecContext) => new Date(Date.now() + cfgNumber(ec.cfg, "replyTimeoutHours", 24) * 3_600_000);
  const sentSoFar = (ec: ExecContext) => ec.ctx.agentSent?.[ec.node.id] ?? 0;
  const addSent = (ec: ExecContext, n: number) => {
    ec.ctx.agentSent = { ...(ec.ctx.agentSent ?? {}), [ec.node.id]: sentSoFar(ec) + n };
  };

  async function talk(ec: ExecContext, pending: InboundMessage[]): Promise<NodeResult> {
    const org = ec.run.organizationId;
    const agent = await prisma.conversationAgent.findFirst({ where: { id: cfgString(ec.cfg, "agentId"), organizationId: org, isActive: true } });
    if (!agent) throw new PermanentError("O agente escolhido não existe mais ou foi desativado.");
    const [lead, company, history] = await Promise.all([
      prisma.lead.findFirst({
        where: { id: ec.run.leadId, organizationId: org, deletedAt: null },
        select: { companyName: true, contactName: true, city: true, niche: true, interest: true, customFields: true, stage: { select: { name: true } }, tags: { select: { tag: { select: { name: true } } } } },
      }),
      prisma.aIConfiguration.findUnique({ where: { organizationId: org }, select: { senderName: true, serviceOffered: true } }),
      conversationHistory(org, ec.run.leadId),
    ]);
    if (!lead) throw new PermanentError("O lead foi excluído.", "lead_deleted");
    const materialIds = cfgList(ec.cfg, "materials");
    const materials = materialIds.length
      ? await prisma.mediaAsset.findMany({ where: { id: { in: materialIds }, organizationId: org, deletedAt: null }, select: { id: true, name: true, kind: true } })
      : [];
    const maxMessages = cfgNumber(ec.cfg, "maxMessages", 8);
    const response = await ai().respond({
      organizationId: org,
      role,
      agent,
      node: {
        objective: cfgString(ec.cfg, "objective"),
        instructions: cfgString(ec.cfg, "instructions"),
        knowledge: cfgString(ec.cfg, "knowledge"),
        tone: cfgString(ec.cfg, "tone"),
        completionCriteria: cfgString(ec.cfg, "completionCriteria"),
        handoffConditions: cfgString(ec.cfg, "handoffConditions"),
        maxMessages,
        sentSoFar: sentSoFar(ec),
      },
      lead: { nome: lead.contactName ?? lead.companyName, empresa: lead.companyName, cidade: lead.city, ramo: lead.niche, etapa: lead.stage.name, interesse: lead.interest, etiquetas: lead.tags.map((t) => t.tag.name), campos: lead.customFields },
      company: company ?? {},
      materials,
      history,
      opening: pending.length === 0,
    });
    markHandled(ec.ctx, pending);
    ec.ctx.intent = response.intent;
    ec.ctx.intentReason = response.reason;

    // Uma pessoa respondeu enquanto a IA pensava: a IA não fala por cima.
    if (pending.length) {
      const human = await prisma.whatsAppMessage.findFirst({
        where: { organizationId: org, conversation: { leadId: ec.run.leadId }, direction: "OUTBOUND", automationRunId: null, createdAt: { gt: pending.at(-1)!.createdAt } },
        select: { id: true },
      });
      if (human) return { type: "end", outcome: "human_took_over", output: { reason: "Uma pessoa respondeu antes do agente" }, label: "Atendimento assumido por uma pessoa" };
    }

    let sent = 0;
    if (response.reply) {
      await send(ec, { kind: "TEXT", body: response.reply }, `:reply:${pending.at(-1)?.id ?? "opening"}`);
      sent++;
    }
    for (const id of response.materialIds) {
      const m = materials.find((x) => x.id === id)!;
      await send(ec, { kind: m.kind as AutoMessage["kind"], body: `[${m.name}]`, mediaAssetId: m.id, meta: {} }, `:mat:${id}:${pending.at(-1)?.id ?? "opening"}`);
      sent++;
    }
    addSent(ec, sent);
    const output = { reply: response.reply, intent: response.intent, action: response.action, reason: response.reason, materials: response.materialIds, answered: pending.map((p) => p.body).join(" / ").slice(0, 500) };
    const label = pending.length ? "Agente respondeu" : "Agente iniciou a conversa";
    if (response.action === "success") return next("success", output, `${label} — objetivo concluído`);
    if (response.action === "failure") return next("failure", output, `${label} — sem interesse`);
    if (response.action === "handoff") return next("handoff", output, `${label} — transferir para humano`);
    if (sentSoFar(ec) >= maxMessages) return next("limit", output, `${label} — limite de mensagens atingido`);
    return { type: "wait", waitingFor: "REPLY", until: timeout(ec), output, label: `${label} — aguardando o cliente`, acceptsReply: true };
  }

  return {
    async execute(ec) {
      ec.ctx.agentSent = { ...(ec.ctx.agentSent ?? {}), [ec.node.id]: 0 };
      const pending = await pendingInbound(ec.run, ec.ctx);
      if (pending.length) return talk(ec, pending);
      if (cfgBool(ec.cfg, "sendOpening", false)) return talk(ec, []);
      return { type: "wait", waitingFor: "REPLY", until: timeout(ec), label: "Agente aguardando o cliente falar", acceptsReply: true };
    },
    onReply: (ec, pending) => talk(ec, pending),
    onTimeout: async () => next("no_reply", {}, "Cliente não respondeu ao agente no prazo"),
  };
}

const classifyIntent: NodeHandler = {
  async execute(ec) {
    const pending = await pendingInbound(ec.run, ec.ctx);
    if (pending.length) return this.onReply!(ec, pending);
    return { type: "wait", waitingFor: "REPLY", until: new Date(Date.now() + cfgNumber(ec.cfg, "replyTimeoutHours", 24) * 3_600_000), label: "Aguardando resposta para classificar", acceptsReply: true };
  },
  async onReply(ec, pending) {
    const text = pending.map((p) => p.body).join("\n");
    const agent = cfgString(ec.cfg, "agentId") ? await prisma.conversationAgent.findFirst({ where: { id: cfgString(ec.cfg, "agentId"), organizationId: ec.run.organizationId } }) : null;
    const history = await conversationHistory(ec.run.organizationId, ec.run.leadId, 15);
    const r = await ai().classify({ organizationId: ec.run.organizationId, text, history, instructions: agent?.instructions });
    markHandled(ec.ctx, pending);
    ec.ctx.intent = r.intent;
    ec.ctx.intentReason = r.reason;
    const chosen = cfgList(ec.cfg, "intents");
    const handle = chosen.includes(r.intent) ? r.intent : "OTHER";
    return next(handle, { intent: r.intent, reason: r.reason, usedAi: r.usedAi, text: text.slice(0, 500) }, `Intenção identificada: ${INTENT_LABEL[r.intent] ?? r.intent}`);
  },
  onTimeout: async () => next("no_reply", {}, "Cliente não respondeu no prazo"),
};

const INTENT_LABEL: Record<string, string> = {
  INTERESTED: "interessado", QUESTION: "com dúvidas", PRICE_OBJECTION: "objeção de preço", TRUST_OBJECTION: "objeção de confiança",
  THINKING: "quer pensar", READY_TO_BUY: "quer comprar", NOT_INTERESTED: "sem interesse", WANTS_HUMAN: "pediu atendimento humano", OTHER: "outra",
};

// ───────────── Controle ─────────────

const wait: NodeHandler = {
  async execute(ec) {
    const until = waitUntil(ec.cfg as never);
    return { type: "wait", waitingFor: "TIMER", until, output: { until: until.toISOString() }, label: `Aguardando até ${until.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}`, acceptsReply: cfgBool(ec.cfg, "interruptOnReply", true) };
  },
  async onReply(ec, pending) {
    if (!cfgBool(ec.cfg, "interruptOnReply", true)) return { type: "stay" };
    markHandled(ec.ctx, pending);
    return next("replied", { reply: pending.map((p) => p.body).join(" / ").slice(0, 500) }, "Cliente respondeu durante a espera — espera interrompida");
  },
  onTimeout: async () => next("done", {}, "Espera concluída"),
};

const waitReply: NodeHandler = {
  async execute(ec) {
    listenFromLastOutbound(ec.ctx);
    const ms = cfgNumber(ec.cfg, "amount", 2) * (UNIT_MS[cfgString(ec.cfg, "unit", "hours")] ?? UNIT_MS.hours!);
    const until = new Date(Date.now() + ms);
    return { type: "wait", waitingFor: "REPLY", until, output: { until: until.toISOString() }, label: "Aguardando resposta do cliente", acceptsReply: true };
  },
  async onReply(ec, pending) {
    markHandled(ec.ctx, pending);
    return next("replied", { reply: pending.map((p) => p.body).join(" / ").slice(0, 500) }, "Cliente respondeu");
  },
  onTimeout: async () => next("timeout", {}, "Cliente não respondeu no prazo"),
};

const replied: NodeHandler = {
  async execute(ec) {
    const since = cfgString(ec.cfg, "since", "last_message") === "run_start" || !ec.ctx.lastOutboundAt ? ec.run.startedAt : new Date(ec.ctx.lastOutboundAt);
    const count = await prisma.whatsAppMessage.count({ where: { organizationId: ec.run.organizationId, direction: "INBOUND", conversation: { leadId: ec.run.leadId }, createdAt: { gt: since } } });
    return next(count > 0 ? "yes" : "no", { replies: count }, count > 0 ? "O lead respondeu" : "O lead não respondeu");
  },
};

const keywords: NodeHandler = {
  async execute(ec) {
    const pending = await pendingInbound(ec.run, ec.ctx);
    const text = pending.length ? pending.map((p) => p.body).join(" ") : ((await lastInbound(ec.run))?.body ?? "");
    const words = cfgList(ec.cfg, "keywords").map(normalize).filter(Boolean);
    const t = normalize(text);
    const hits = words.filter((w) => t.includes(w));
    const ok = cfgString(ec.cfg, "matchMode", "any") === "all" ? hits.length === words.length && words.length > 0 : hits.length > 0;
    return next(ok ? "match" : "no_match", { found: hits, text: text.slice(0, 300) }, ok ? `Palavras encontradas: ${hits.join(", ")}` : "Nenhuma palavra-chave encontrada");
  },
};

/** Caminho cuja palavra aparece na mensagem (o primeiro, na ordem configurada) ou "other". */
function pickRoute(cfg: Record<string, unknown>, text: string) {
  const routes = Array.isArray(cfg.routes) ? (cfg.routes as { id?: string; label?: string; keywords?: unknown }[]) : [];
  const t = normalize(text);
  for (const r of routes) {
    if (typeof r.id !== "string") continue;
    const words = (Array.isArray(r.keywords) ? r.keywords : []).filter((k): k is string => typeof k === "string").map((k) => normalize(k.trim())).filter(Boolean);
    const hit = words.find((w) => t.includes(w));
    if (hit) return { id: r.id, label: r.label?.trim() || "caminho", hit };
  }
  return null;
}

const replyRouter: NodeHandler = {
  async execute(ec) {
    // Vale o que o cliente escreveu depois da última mensagem da automação (mesmo que antes de chegar aqui).
    listenFromLastOutbound(ec.ctx);
    const pending = await pendingInbound(ec.run, ec.ctx);
    if (pending.length) return replyRouter.onReply!(ec, pending);
    const until = new Date(Date.now() + cfgNumber(ec.cfg, "replyTimeoutHours", 24) * 3_600_000);
    return { type: "wait", waitingFor: "REPLY", until, output: { until: until.toISOString() }, label: "Aguardando a resposta do cliente", acceptsReply: true };
  },
  async onReply(ec, pending) {
    markHandled(ec.ctx, pending);
    const text = pending.map((p) => p.body).join(" ");
    const route = pickRoute(ec.cfg, text);
    const reply = text.slice(0, 500);
    if (!route) return next("other", { reply }, "Cliente respondeu, sem palavra de nenhum caminho");
    return next(route.id, { reply, found: route.hit }, `Cliente falou "${route.hit}": caminho ${route.label}`);
  },
  onTimeout: async () => next("no_reply", {}, "Cliente não respondeu no prazo"),
};

const intentCheck: NodeHandler = {
  async execute(ec) {
    const intent = ec.ctx.intent ?? "OTHER";
    const handle = cfgList(ec.cfg, "intents").includes(intent) ? intent : "OTHER";
    return next(handle, { intent }, `Intenção: ${INTENT_LABEL[intent] ?? intent}`);
  },
};

const condition: NodeHandler = {
  async execute(ec) {
    const org = ec.run.organizationId;
    const lead = await prisma.lead.findFirst({ where: { id: ec.run.leadId, organizationId: org, deletedAt: null }, include: { tags: { select: { tagId: true } } } });
    if (!lead) throw new PermanentError("O lead foi excluído.", "lead_deleted");
    const subject = cfgString(ec.cfg, "subject", "stage");
    const op = cfgString(ec.cfg, "operator", "eq");
    const value = cfgString(ec.cfg, "value");
    const compare = (actual: unknown) => {
      const a = normalize(String(actual ?? ""));
      const b = normalize(value);
      if (op === "gt") return Number(actual) > Number(value);
      if (op === "lt") return Number(actual) < Number(value);
      if (op === "contains") return a.includes(b);
      if (op === "neq") return a !== b;
      return a === b;
    };
    let result: boolean;
    switch (subject) {
      case "stage": result = lead.stageId === cfgString(ec.cfg, "stageId"); break;
      case "tag": result = lead.tags.some((t) => t.tagId === cfgString(ec.cfg, "tagId")); break;
      case "interest": result = lead.interest === cfgString(ec.cfg, "interest"); break;
      case "score": result = compare(lead.score); break;
      case "city": result = compare(lead.city); break;
      case "niche": result = compare(lead.niche); break;
      case "has_email": result = !!lead.email; break;
      case "has_reply": result = (await prisma.whatsAppMessage.count({ where: { organizationId: org, direction: "INBOUND", conversation: { leadId: lead.id } } })) > 0; break;
      case "custom_field": result = compare((lead.customFields as Record<string, unknown>)?.[cfgString(ec.cfg, "fieldKey")]); break;
      case "intent": result = ec.ctx.intent === cfgString(ec.cfg, "intent"); break;
      default: throw new PermanentError(`Condição desconhecida: ${subject}`);
    }
    return next(result ? "true" : "false", { subject, result }, `Condição: ${result ? "sim" : "não"}`);
  },
};

const split: NodeHandler = {
  async execute(ec) {
    const paths = (Array.isArray(ec.cfg.paths) ? ec.cfg.paths : []) as { id: string; label?: string; weight: number }[];
    const valid = paths.filter((p) => typeof p.id === "string" && p.weight > 0);
    if (valid.length < 2) throw new PermanentError("Configure pelo menos dois caminhos.");
    const total = valid.reduce((s, p) => s + p.weight, 0);
    let roll = (createHash("sha256").update(`${ec.run.id}:${ec.node.id}`).digest().readUInt32BE(0) / 0xffffffff) * total;
    const chosen = valid.find((p) => (roll -= p.weight) < 0) ?? valid.at(-1)!;
    return next(chosen.id, { path: chosen.label ?? chosen.id }, `Caminho sorteado: ${chosen.label ?? chosen.id}`);
  },
};

const handoff: NodeHandler = {
  async execute(ec) {
    const org = ec.run.organizationId;
    const lead = await prisma.lead.findFirst({ where: { id: ec.run.leadId, organizationId: org }, select: { id: true, companyName: true, ownerId: true } });
    if (!lead) throw new PermanentError("O lead foi excluído.", "lead_deleted");
    let assignee = cfgString(ec.cfg, "assigneeId") || lead.ownerId;
    if (assignee && !(await prisma.membership.findUnique({ where: { userId_organizationId: { userId: assignee, organizationId: org } } }))) assignee = lead.ownerId;
    const note = renderTemplate(cfgString(ec.cfg, "note"), await vars(ec)) || `${lead.companyName} precisa de atendimento humano.`;
    if (assignee && assignee !== lead.ownerId) {
      await prisma.lead.update({ where: { id: lead.id }, data: { ownerId: assignee } });
      domainEvents.emit("lead.owner_assigned", { organizationId: org, leadId: lead.id, ownerId: assignee, byAutomationRunId: ec.run.id });
    }
    let taskId: string | null = null;
    if (cfgBool(ec.cfg, "createTask", true)) {
      const task = await prisma.task.create({ data: { organizationId: org, leadId: lead.id, assigneeId: assignee, type: "FOLLOW_UP", title: `Atender ${lead.companyName}`.slice(0, 200), description: note.slice(0, 2000), dueAt: new Date() } });
      taskId = task.id;
    }
    await prisma.leadActivity.create({ data: { organizationId: org, leadId: lead.id, type: "TASK_CREATED", description: `Transferido para atendimento humano: ${note}`.slice(0, 500), metadata: { automationRunId: ec.run.id, taskId } } });
    const users = assignee ? [assignee] : (await prisma.membership.findMany({ where: { organizationId: org }, select: { userId: true } })).map((m) => m.userId);
    for (const userId of users) {
      const notification = await prisma.notification.create({ data: { organizationId: org, userId, title: `Atendimento humano: ${lead.companyName}`.slice(0, 200), body: note.slice(0, 1000), link: `/mensagens?lead=${lead.id}` } });
      officeEvents.publish(org, "notification:new", { userId, notification });
    }
    return { type: "end", outcome: "handoff", output: { assigneeId: assignee, taskId, note }, label: "Transferido para atendente" };
  },
};

const startAutomation: NodeHandler = {
  async execute(ec) {
    return { type: "end", outcome: "handoff_automation", output: { startAutomationId: cfgString(ec.cfg, "automationId") }, label: "Encaminhado para outra automação" };
  },
};

const end: NodeHandler = {
  async execute(ec) {
    const outcome = cfgString(ec.cfg, "outcome", "completed");
    return { type: "end", outcome, output: { outcome }, label: "Automação finalizada" };
  },
};

// ───────────── CRM ─────────────

async function stageByKind(organizationId: string, leadId: string, kind: "WON" | "LOST") {
  const lead = await prisma.lead.findFirst({ where: { id: leadId, organizationId, deletedAt: null }, select: { pipelineId: true } });
  if (!lead) throw new PermanentError("O lead foi excluído.", "lead_deleted");
  const stage = await prisma.pipelineStage.findFirst({ where: { pipelineId: lead.pipelineId, kind }, orderBy: { position: "asc" } });
  if (!stage) throw new PermanentError(`O funil não tem etapa de ${kind === "WON" ? "cliente convertido" : "perdido"}.`);
  return stage;
}

async function tagName(organizationId: string, tagId: string) {
  const tag = await prisma.tag.findFirst({ where: { id: tagId, organizationId } });
  if (!tag) throw new PermanentError("A etiqueta não existe mais.");
  return tag;
}

const activity = (ec: ExecContext, type: Prisma.LeadActivityCreateManyInput["type"], description: string, metadata: Prisma.InputJsonObject = {}) =>
  prisma.leadActivity.create({ data: { organizationId: ec.run.organizationId, leadId: ec.run.leadId, type, description: description.slice(0, 500), metadata: { ...metadata, automationRunId: ec.run.id } } });

const crmStage: NodeHandler = {
  async execute(ec) {
    const stageId = cfgString(ec.cfg, "stageId");
    const stage = await prisma.pipelineStage.findFirst({ where: { id: stageId, organizationId: ec.run.organizationId } });
    if (!stage) throw new PermanentError("A etapa escolhida não existe mais.");
    const r = await moveLead(ec.run.organizationId, null, ec.run.leadId, stageId, 0, { byAutomationRunId: ec.run.id });
    return next("out", { stage: stage.name, changed: r.changed }, `Etapa alterada para ${stage.name}`);
  },
};

const crmAddTag: NodeHandler = {
  async execute(ec) {
    const tag = await tagName(ec.run.organizationId, cfgString(ec.cfg, "tagId"));
    const existing = await prisma.leadTag.findUnique({ where: { leadId_tagId: { leadId: ec.run.leadId, tagId: tag.id } } });
    if (!existing) {
      await prisma.leadTag.create({ data: { leadId: ec.run.leadId, tagId: tag.id } });
      await activity(ec, "LEAD_UPDATED", `Etiqueta "${tag.name}" adicionada pela automação`);
      domainEvents.emit("lead.tag_added", { organizationId: ec.run.organizationId, leadId: ec.run.leadId, tagId: tag.id, byAutomationRunId: ec.run.id });
    }
    return next("out", { tag: tag.name }, `Etiqueta "${tag.name}" adicionada`);
  },
};

const crmRemoveTag: NodeHandler = {
  async execute(ec) {
    const tag = await tagName(ec.run.organizationId, cfgString(ec.cfg, "tagId"));
    const { count } = await prisma.leadTag.deleteMany({ where: { leadId: ec.run.leadId, tagId: tag.id } });
    if (count) await activity(ec, "LEAD_UPDATED", `Etiqueta "${tag.name}" removida pela automação`);
    return next("out", { tag: tag.name, removed: count > 0 }, `Etiqueta "${tag.name}" removida`);
  },
};

const crmCustomField: NodeHandler = {
  async execute(ec) {
    const org = ec.run.organizationId;
    const key = cfgString(ec.cfg, "fieldKey");
    const def = await prisma.customFieldDefinition.findFirst({ where: { organizationId: org, key } });
    if (!def) throw new PermanentError("O campo personalizado não existe mais.");
    const raw = renderTemplate(cfgString(ec.cfg, "value"), await vars(ec));
    let value: string | number | boolean = raw;
    if (def.type === "NUMBER") {
      value = Number(raw.replace(",", "."));
      if (!Number.isFinite(value)) throw new PermanentError(`"${raw}" não é um número para o campo ${def.label}.`);
    } else if (def.type === "BOOLEAN") {
      value = /^(sim|true|1|yes)$/i.test(raw.trim());
    } else if (def.type === "SELECT" && !def.options.includes(raw)) {
      throw new PermanentError(`"${raw}" não é uma opção do campo ${def.label} (${def.options.join(", ")}).`);
    }
    const lead = await prisma.lead.findFirst({ where: { id: ec.run.leadId, organizationId: org }, select: { customFields: true } });
    if (!lead) throw new PermanentError("O lead foi excluído.", "lead_deleted");
    await prisma.lead.update({ where: { id: ec.run.leadId }, data: { customFields: { ...((lead.customFields as object) ?? {}), [key]: value } } });
    await activity(ec, "LEAD_UPDATED", `Campo "${def.label}" atualizado pela automação`);
    return next("out", { field: def.label, value }, `Campo "${def.label}" atualizado`);
  },
};

const crmNote: NodeHandler = {
  async execute(ec) {
    const body = renderTemplate(cfgString(ec.cfg, "text"), await vars(ec));
    if (!body) throw new PermanentError("A observação ficou vazia.");
    await prisma.leadNote.create({ data: { organizationId: ec.run.organizationId, leadId: ec.run.leadId, body: body.slice(0, 5000) } });
    await activity(ec, "NOTE_ADDED", body.slice(0, 120));
    return next("out", { note: body.slice(0, 300) }, "Observação adicionada");
  },
};

const crmOwner: NodeHandler = {
  async execute(ec) {
    const org = ec.run.organizationId;
    const ownerId = cfgString(ec.cfg, "ownerId");
    const member = await prisma.membership.findUnique({ where: { userId_organizationId: { userId: ownerId, organizationId: org } }, include: { user: { select: { name: true } } } });
    if (!member) throw new PermanentError("A pessoa escolhida não faz mais parte da equipe.");
    const lead = await prisma.lead.findFirst({ where: { id: ec.run.leadId, organizationId: org }, select: { ownerId: true } });
    if (lead?.ownerId !== ownerId) {
      await prisma.lead.update({ where: { id: ec.run.leadId }, data: { ownerId } });
      await activity(ec, "LEAD_UPDATED", `Responsável alterado para ${member.user.name} pela automação`);
      domainEvents.emit("lead.owner_assigned", { organizationId: org, leadId: ec.run.leadId, ownerId, byAutomationRunId: ec.run.id });
    }
    return next("out", { owner: member.user.name }, `Responsável: ${member.user.name}`);
  },
};

const ACTIVITY_TEXT: Record<string, string> = {
  MESSAGE_SENT: "Contato realizado",
  REPLY_RECEIVED: "Resposta recebida",
  INTEREST_SHOWN: "Demonstrou interesse",
  MEETING_SCHEDULED: "Reunião agendada",
  PROPOSAL_SENT: "Proposta enviada",
};

const crmActivity: NodeHandler = {
  async execute(ec) {
    const type = cfgString(ec.cfg, "activityType", "INTEREST_SHOWN");
    if (!ACTIVITY_TEXT[type]) throw new PermanentError("Tipo de atividade inválido.");
    const description = renderTemplate(cfgString(ec.cfg, "description"), await vars(ec)) || ACTIVITY_TEXT[type]!;
    await activity(ec, type as never, description);
    const contact = type === "MESSAGE_SENT" || type === "REPLY_RECEIVED";
    await prisma.lead.update({ where: { id: ec.run.leadId }, data: { ...(contact ? { lastContactAt: new Date() } : {}), ...(type === "INTEREST_SHOWN" ? { interest: "HIGH" } : {}) } });
    return next("out", { activity: ACTIVITY_TEXT[type]! }, `Atividade registrada: ${ACTIVITY_TEXT[type]}`);
  },
};

const crmConverted: NodeHandler = {
  async execute(ec) {
    const stage = await stageByKind(ec.run.organizationId, ec.run.leadId, "WON");
    await moveLead(ec.run.organizationId, null, ec.run.leadId, stage.id, 0, { byAutomationRunId: ec.run.id });
    return next("out", { stage: stage.name }, "Lead marcado como convertido");
  },
};

const crmLost: NodeHandler = {
  async execute(ec) {
    const stage = await stageByKind(ec.run.organizationId, ec.run.leadId, "LOST");
    await moveLead(ec.run.organizationId, null, ec.run.leadId, stage.id, 0, { byAutomationRunId: ec.run.id });
    const reason = renderTemplate(cfgString(ec.cfg, "reason"), await vars(ec));
    if (reason) await prisma.leadNote.create({ data: { organizationId: ec.run.organizationId, leadId: ec.run.leadId, body: `Motivo da perda: ${reason}`.slice(0, 5000) } });
    return next("out", { stage: stage.name, reason }, "Lead marcado como perdido");
  },
};

const triggerPassThrough: NodeHandler = { execute: async () => next("out") };

export const NODE_HANDLERS: Record<string, NodeHandler> = {
  "message.text": textMessage,
  "message.image": mediaMessage("IMAGE", "Imagem"),
  "message.video": mediaMessage("VIDEO", "Vídeo"),
  "message.document": mediaMessage("DOCUMENT", "Documento"),
  "message.audio": audioMessage,
  "message.location": locationMessage,
  "message.dynamic": dynamicMessage,
  "ai.attendance": conversationAgent("ATTENDANCE"),
  "ai.sales": conversationAgent("SALES"),
  "ai.follow_up": conversationAgent("FOLLOW_UP"),
  "ai.objections": conversationAgent("OBJECTIONS"),
  "ai.qualification": conversationAgent("QUALIFICATION"),
  "ai.intent": classifyIntent,
  "control.wait": wait,
  "control.wait_reply": waitReply,
  "control.replied": replied,
  "control.keywords": keywords,
  "control.reply_router": replyRouter,
  "control.intent": intentCheck,
  "control.condition": condition,
  "control.split": split,
  "control.handoff": handoff,
  "control.start_automation": startAutomation,
  "control.end": end,
  "crm.stage": crmStage,
  "crm.add_tag": crmAddTag,
  "crm.remove_tag": crmRemoveTag,
  "crm.custom_field": crmCustomField,
  "crm.note": crmNote,
  "crm.owner": crmOwner,
  "crm.activity": crmActivity,
  "crm.converted": crmConverted,
  "crm.lost": crmLost,
};
for (const t of ["lead_created", "message_received", "first_message", "stage_changed", "tag_added", "no_reply", "manual", "owner_assigned"]) NODE_HANDLERS[`trigger.${t}`] = triggerPassThrough;

export const isIntent = (v: string): v is Intent => (INTENT_VALUES as string[]).includes(v) || v === "OTHER";
