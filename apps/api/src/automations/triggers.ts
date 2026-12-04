import type { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { domainEvents } from "../lib/domain-events.js";
import { serializeByKey } from "../lib/keyed-queue.js";
import { normalize } from "./runtime.js";
import { onHumanMessage, onMessageFailed, routeInbound, startRun } from "./engine.js";

/**
 * Liga os eventos do CRM e do WhatsApp aos gatilhos das automações ativas. Cada disparo tem uma
 * chave de idempotência: o mesmo evento nunca inicia a mesma automação duas vezes.
 */

interface ActiveTrigger {
  automationId: string;
  versionId: string;
  config: Record<string, unknown>;
}

async function activeTriggers(organizationId: string, triggerType: string): Promise<ActiveTrigger[]> {
  const automations = await prisma.automation.findMany({
    where: { organizationId, status: "ACTIVE", deletedAt: null, publishedVersionId: { not: null } },
    select: { id: true, publishedVersionId: true },
  });
  if (!automations.length) return [];
  const versions = await prisma.automationVersion.findMany({
    where: { id: { in: automations.map((a) => a.publishedVersionId!) }, triggerType },
    select: { id: true, automationId: true, triggerConfig: true },
  });
  return versions.map((v) => ({ automationId: v.automationId, versionId: v.id, config: (v.triggerConfig ?? {}) as Record<string, unknown> }));
}

const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === "string") : []);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

async function leadSource(leadId: string) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { source: { select: { type: true, label: true } } } });
  if (!lead?.source) return "MANUAL";
  return lead.source.label.startsWith("WhatsApp") ? "WHATSAPP" : lead.source.type;
}

/** A mensagem ativa o gatilho? mode: contains (padrão), exact ou starts. Sem palavras = qualquer mensagem. */
export function matchesKeywords(body: string, keywords: string[], mode: unknown = "contains") {
  const words = keywords.map((k) => normalize(k.trim())).filter(Boolean);
  if (!words.length) return true;
  const t = normalize(body).trim();
  if (mode === "exact") return words.some((k) => t === k);
  if (mode === "starts") return words.some((k) => t.startsWith(k));
  return words.some((k) => t.includes(k));
}

async function fire(organizationId: string, triggerType: string, leadId: string, key: string, data: Prisma.InputJsonObject, accept: (t: ActiveTrigger) => boolean | Promise<boolean>, extra: { triggerMessageAt?: Date } = {}) {
  const triggers = await activeTriggers(organizationId, triggerType);
  for (const t of triggers) {
    if (!(await accept(t))) continue;
    const r = await startRun({ organizationId, automationId: t.automationId, versionId: t.versionId, leadId, triggerType, triggerData: data, idempotencyKey: `${key}:${t.automationId}`, triggerMessageAt: extra.triggerMessageAt });
    if (!r.started) logger.debug({ automationId: t.automationId, leadId, reason: r.reason }, "gatilho não iniciou execução");
  }
}

async function onLeadCreated(e: { organizationId: string; leadId: string; source: string }) {
  const lead = await prisma.lead.findUnique({ where: { id: e.leadId }, select: { city: true, niche: true, phoneE164: true, hasWhatsapp: true } });
  if (!lead) return;
  await fire(e.organizationId, "trigger.lead_created", e.leadId, `lead_created:${e.leadId}`, { source: e.source }, (t) => {
    const sources = list(t.config.sources);
    if (sources.length && !sources.includes(e.source)) return false;
    if (str(t.config.city) && normalize(str(t.config.city)) !== normalize(lead.city ?? "")) return false;
    if (str(t.config.niche) && !normalize(lead.niche ?? "").includes(normalize(str(t.config.niche)))) return false;
    if (t.config.requireWhatsapp !== false && (!lead.phoneE164 || lead.hasWhatsapp === false)) return false;
    return true;
  });
}

async function onInbound(e: { organizationId: string; leadId: string; messageId: string; body: string; isFirst: boolean; optOut: boolean; leadCreated: boolean }) {
  if (e.optOut) return; // a lista de bloqueio já encerrou as execuções do contato
  // 1) Contato numa execução ativa: a resposta vai para ela (interrompe esperas).
  if (await routeInbound(e.organizationId, e.leadId)) return;
  // 2) Senão, gatilhos de mensagem.
  const message = await prisma.whatsAppMessage.findUnique({ where: { id: e.messageId }, select: { createdAt: true } });
  const at = message?.createdAt;
  const source = await leadSource(e.leadId);
  const data = { messageId: e.messageId, text: e.body.slice(0, 300), firstContact: e.isFirst };
  if (e.isFirst) {
    await fire(e.organizationId, "trigger.first_message", e.leadId, `first_message:${e.leadId}`, data, (t) => (t.config.createLead === false && e.leadCreated ? false : matchesKeywords(e.body, list(t.config.keywords), t.config.match)), { triggerMessageAt: at });
  }
  await fire(e.organizationId, "trigger.message_received", e.leadId, `message:${e.messageId}`, data, (t) => {
    if (t.config.onlyFirstContact === true && !e.isFirst) return false;
    if (t.config.existingLead === "existing" && e.leadCreated) return false;
    if (t.config.existingLead === "new" && !e.leadCreated) return false;
    const sources = list(t.config.sources);
    if (sources.length && !sources.includes(source)) return false;
    return matchesKeywords(e.body, list(t.config.keywords), t.config.match);
  }, { triggerMessageAt: at });
  if (e.leadCreated) await onLeadCreated({ organizationId: e.organizationId, leadId: e.leadId, source: "WHATSAPP" });
}

async function onStageChanged(e: { organizationId: string; leadId: string; fromStageId: string; toStageId: string }) {
  await fire(e.organizationId, "trigger.stage_changed", e.leadId, `stage:${e.leadId}:${e.toStageId}:${Date.now()}`, { fromStageId: e.fromStageId, toStageId: e.toStageId }, (t) => {
    if (str(t.config.stageId) !== e.toStageId) return false;
    if (str(t.config.fromStageId) && str(t.config.fromStageId) !== e.fromStageId) return false;
    return true;
  });
}

async function onTagAdded(e: { organizationId: string; leadId: string; tagId: string }) {
  await fire(e.organizationId, "trigger.tag_added", e.leadId, `tag:${e.leadId}:${e.tagId}:${Date.now()}`, { tagId: e.tagId }, (t) => str(t.config.tagId) === e.tagId);
}

async function onOwnerAssigned(e: { organizationId: string; leadId: string; ownerId: string | null }) {
  if (!e.ownerId) return;
  await fire(e.organizationId, "trigger.owner_assigned", e.leadId, `owner:${e.leadId}:${e.ownerId}:${Date.now()}`, { ownerId: e.ownerId }, (t) => !str(t.config.ownerId) || str(t.config.ownerId) === e.ownerId);
}

/**
 * "Lead sem responder": procura conversas em que a última mensagem foi nossa, há mais de N horas.
 * Cada silêncio dispara uma vez (a chave inclui o horário da última mensagem).
 */
export async function scanNoReply(now = new Date()) {
  const versions = await prisma.automationVersion.findMany({
    where: { triggerType: "trigger.no_reply", isTest: false, automation: { status: "ACTIVE", deletedAt: null } },
    select: { id: true, organizationId: true, automationId: true, triggerConfig: true, automation: { select: { publishedVersionId: true } } },
  });
  let started = 0;
  for (const v of versions.filter((x) => x.automation.publishedVersionId === x.id)) {
    const cfg = (v.triggerConfig ?? {}) as { hours?: number; stageId?: string };
    const hours = typeof cfg.hours === "number" && cfg.hours >= 1 ? cfg.hours : 48;
    const cutoff = new Date(now.getTime() - hours * 3_600_000);
    const convs = await prisma.whatsAppConversation.findMany({
      where: {
        organizationId: v.organizationId,
        leadId: { not: null },
        lastMessageAt: { lt: cutoff, gt: new Date(cutoff.getTime() - 30 * 86_400_000) },
        sequencePaused: false,
        lead: { deletedAt: null, stage: { kind: "OPEN", ...(cfg.stageId ? { id: cfg.stageId } : {}) } },
      },
      select: { leadId: true, lastMessageAt: true, lastInboundAt: true },
      take: 200,
    });
    for (const c of convs) {
      // A última mensagem precisa ser nossa (sem resposta depois dela).
      if (c.lastInboundAt && c.lastInboundAt >= c.lastMessageAt!) continue;
      const r = await startRun({
        organizationId: v.organizationId,
        automationId: v.automationId,
        versionId: v.id,
        leadId: c.leadId!,
        triggerType: "trigger.no_reply",
        triggerData: { hours, lastMessageAt: c.lastMessageAt!.toISOString() },
        idempotencyKey: `no_reply:${v.automationId}:${c.leadId}:${c.lastMessageAt!.getTime()}`,
      });
      if (r.started) started++;
      if (started >= 50) return started; // ritmo: no máximo 50 por varredura
    }
  }
  return started;
}

let registered = false;
/** Assina os eventos de domínio (idempotente). */
export function registerAutomationTriggers() {
  if (registered) return;
  registered = true;
  domainEvents.on("lead.created", onLeadCreated);
  // Mensagens do mesmo contato, uma de cada vez: a 2ª vê a execução que a 1ª iniciou (e vira resposta a ela).
  domainEvents.on("whatsapp.inbound", (e) => serializeByKey(`lead:${e.leadId}`, () => onInbound(e)));
  domainEvents.on("lead.stage_changed", onStageChanged);
  domainEvents.on("lead.tag_added", onTagAdded);
  domainEvents.on("lead.owner_assigned", onOwnerAssigned);
  domainEvents.on("whatsapp.human_outbound", (e) => onHumanMessage(e.organizationId, e.leadId));
  domainEvents.on("whatsapp.message_failed", (e) => onMessageFailed(e.organizationId, e.automationRunId, e.error));
}
