import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { AppError, notFound } from "../lib/errors.js";
import { composeForLead, type MessageKind } from "../agents/workers/writer.worker.js";
import { queueMessage, todayUsage } from "./messages.service.js";

/**
 * Envio automático: as mensagens da missão entram numa lista e saem uma a uma, respeitando horário
 * comercial, intervalo, limite diário, lista de bloqueio e "sem resposta" (travas do queueMessage).
 * Cada empresa recebe no máximo uma mensagem inicial e um follow-up.
 */
const TZ = "America/Sao_Paulo";
const FRESH_STAGES = ["new", "qualified"];
const MAX_ATTEMPTS = 3;

export function insideWindow(cfg: { sendHourStart: number; sendHourEnd: number; sendWeekends: boolean }, now = new Date()) {
  const local = new Date(now.toLocaleString("en-US", { timeZone: TZ }));
  const weekend = local.getDay() === 0 || local.getDay() === 6;
  if (weekend && !cfg.sendWeekends) return false;
  return local.getHours() >= cfg.sendHourStart && local.getHours() < cfg.sendHourEnd;
}

const alreadyContacted = async (organizationId: string, phoneE164: string) =>
  (await prisma.whatsAppMessage.count({ where: { organizationId, direction: "OUTBOUND", status: { not: "FAILED" }, conversation: { contactPhone: phoneE164 } } })) > 0;

/** Coloca a mensagem inicial de um lead na lista. Devolve false se o lead não deve receber. */
export async function scheduleInitial(organizationId: string, input: { leadId: string; body: string; followUpBody?: string | null; createdById: string | null; teamRunId?: string | null }) {
  const lead = await prisma.lead.findFirst({ where: { id: input.leadId, organizationId, deletedAt: null }, include: { stage: { select: { key: true } } } });
  if (!lead?.phoneE164 || lead.hasWhatsapp === false || !FRESH_STAGES.includes(lead.stage.key)) return false;
  if (await alreadyContacted(organizationId, lead.phoneE164)) return false;
  // Duas fichas com o mesmo telefone (matriz/filial) não geram duas mensagens.
  const samePhone = await prisma.outreachItem.count({ where: { organizationId, kind: "INITIAL", status: { in: ["PENDING", "QUEUED", "SENT"] }, lead: { phoneE164: lead.phoneE164 } } });
  if (samePhone > 0) return false;
  const existing = await prisma.outreachItem.findUnique({ where: { leadId_kind: { leadId: lead.id, kind: "INITIAL" } } });
  if (existing) {
    // Só uma missão cancelada antes pode ser reagendada.
    if (existing.status !== "CANCELLED") return false;
    await prisma.outreachItem.update({ where: { id: existing.id }, data: { status: "PENDING", reason: null, body: input.body, followUpBody: input.followUpBody ?? null, teamRunId: input.teamRunId ?? null, createdById: input.createdById, notBefore: new Date() } });
    return true;
  }
  await prisma.outreachItem.create({
    data: { organizationId, leadId: lead.id, kind: "INITIAL", body: input.body, followUpBody: input.followUpBody ?? null, createdById: input.createdById, teamRunId: input.teamRunId ?? null },
  });
  return true;
}

/** Confere o que já saiu: marca enviado/falhou, agenda o follow-up e devolve à lista o que caiu por desconexão. */
async function reconcile(organizationId: string, followUpDays: number) {
  const queued = await prisma.outreachItem.findMany({ where: { organizationId, status: "QUEUED" }, take: 50 });
  for (const item of queued) {
    const m = item.messageId ? await prisma.whatsAppMessage.findUnique({ where: { id: item.messageId } }) : null;
    if (m && ["SENT", "DELIVERED", "READ"].includes(m.status)) {
      await prisma.outreachItem.update({ where: { id: item.id }, data: { status: "SENT" } });
      if (item.kind === "INITIAL" && followUpDays > 0 && item.followUpBody !== "") {
        await prisma.outreachItem.createMany({
          data: [{ organizationId, leadId: item.leadId, kind: "FOLLOW_UP", body: item.followUpBody, createdById: item.createdById, teamRunId: item.teamRunId, notBefore: new Date(Date.now() + followUpDays * 86_400_000) }],
          skipDuplicates: true,
        });
      }
    } else if (!m || m.status === "FAILED") {
      if (/n[aã]o tem WhatsApp/i.test(m?.error ?? "")) await prisma.lead.update({ where: { id: item.leadId }, data: { hasWhatsapp: false } });
      const offline = /n[aã]o (est[aá] )?conectado|interrompida pelo rein/i.test(m?.error ?? "");
      await prisma.outreachItem.update({
        where: { id: item.id },
        data: offline && item.attempts < MAX_ATTEMPTS ? { status: "PENDING", messageId: null } : { status: "FAILED", reason: m?.error ?? "Mensagem não encontrada" },
      });
    }
  }
}

async function processOrg(organizationId: string, now: Date) {
  const cfg = await prisma.organizationSettings.upsert({ where: { organizationId }, create: { organizationId }, update: {} });
  await reconcile(organizationId, cfg.followUpDays);
  if (cfg.outreachPaused || !insideWindow(cfg, now)) return;
  const conn = await prisma.whatsAppConnection.findFirst({ where: { organizationId, provider: "WHATSAPP_QR" } });
  if (conn?.status !== "CONNECTED") return;
  // Uma por vez: enquanto houver mensagem na fila de envio, espera. Assim pausar tem efeito imediato.
  if (await prisma.whatsAppMessage.count({ where: { organizationId, status: "QUEUED" } })) return;
  const last = await prisma.whatsAppMessage.findFirst({ where: { organizationId, direction: "OUTBOUND", sentAt: { not: null } }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
  if (last?.sentAt && now.getTime() - last.sentAt.getTime() < cfg.messageIntervalSec * 1000) return;
  const usage = await todayUsage(organizationId);
  if (usage.sentToday >= usage.dailyLimit) return;

  const item = await prisma.outreachItem.findFirst({
    where: { organizationId, status: "PENDING", notBefore: { lte: now } },
    orderBy: [{ notBefore: "asc" }, { createdAt: "asc" }],
    include: { lead: { include: { stage: { select: { key: true } } } } },
  });
  if (!item) return;
  const skip = (reason: string) => prisma.outreachItem.update({ where: { id: item.id }, data: { status: "SKIPPED", reason: reason.slice(0, 500) } });

  if (item.lead.deletedAt || !item.lead.phoneE164) return void (await skip("Lead excluído ou sem telefone"));
  if (item.kind === "INITIAL") {
    if (!FRESH_STAGES.includes(item.lead.stage.key)) return void (await skip("O lead já avançou no funil"));
    if (await alreadyContacted(organizationId, item.lead.phoneE164)) return void (await skip("Este telefone já recebeu mensagem"));
  } else {
    const conv = await prisma.whatsAppConversation.findFirst({ where: { organizationId, contactPhone: item.lead.phoneE164 } });
    if (!conv || conv.lastInboundAt) return void (await skip("O contato já respondeu"));
    if (item.lead.stage.key !== "awaiting_reply") return void (await skip("O lead saiu de Aguardando resposta"));
  }
  try {
    const body = item.body ?? (await composeForLead(organizationId, item.leadId, item.kind as MessageKind));
    const { message } = await queueMessage(organizationId, item.createdById, {
      leadId: item.leadId,
      body,
      idempotencyKey: `out:${item.id}:${item.attempts}`,
      legalBasis: "LEGITIMATE_INTEREST",
    });
    await prisma.outreachItem.update({ where: { id: item.id }, data: { status: "QUEUED", messageId: message.id, body, attempts: { increment: 1 } } });
  } catch (err) {
    if (err instanceof AppError && ["DAILY_LIMIT", "WHATSAPP_DISCONNECTED"].includes(err.code)) return;
    await skip((err as Error).message);
  }
}

/** Chamado a cada poucos segundos pelo servidor. */
export async function runOutreach(now = new Date()) {
  const orgs = await prisma.outreachItem.findMany({ where: { status: { in: ["PENDING", "QUEUED"] } }, distinct: ["organizationId"], select: { organizationId: true } });
  for (const { organizationId } of orgs) {
    await processOrg(organizationId, now).catch((err) => logger.error({ err, organizationId }, "falha no envio automático"));
  }
}

export async function outreachStatus(organizationId: string) {
  const cfg = await prisma.organizationSettings.upsert({ where: { organizationId }, create: { organizationId }, update: {} });
  const [groups, items, conn, usage] = await Promise.all([
    prisma.outreachItem.groupBy({ by: ["status", "kind"], where: { organizationId }, _count: true }),
    prisma.outreachItem.findMany({ where: { organizationId }, orderBy: { updatedAt: "desc" }, take: 300, include: { lead: { select: { companyName: true } } } }),
    prisma.whatsAppConnection.findFirst({ where: { organizationId, provider: "WHATSAPP_QR" }, select: { status: true } }),
    todayUsage(organizationId),
  ]);
  const count = (s: string, kind?: string) => groups.filter((g) => g.status === s && (!kind || g.kind === kind)).reduce((n, g) => n + g._count, 0);
  const last = await prisma.whatsAppMessage.findFirst({ where: { organizationId, direction: "OUTBOUND", sentAt: { not: null } }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
  const order = ["QUEUED", "PENDING", "SENT", "FAILED", "SKIPPED", "CANCELLED"];
  items.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.notBefore.getTime() - b.notBefore.getTime());
  const state = cfg.outreachPaused
    ? "PAUSED"
    : conn?.status !== "CONNECTED"
      ? "DISCONNECTED"
      : usage.sentToday >= usage.dailyLimit
        ? "DAILY_LIMIT"
        : !insideWindow(cfg)
          ? "OUT_OF_HOURS"
          : "ACTIVE";
  return {
    state,
    paused: cfg.outreachPaused,
    window: { start: cfg.sendHourStart, end: cfg.sendHourEnd, weekends: cfg.sendWeekends },
    followUpDays: cfg.followUpDays,
    intervalSec: cfg.messageIntervalSec,
    nextAt: new Date(Math.max(Date.now(), (last?.sentAt?.getTime() ?? 0) + cfg.messageIntervalSec * 1000)),
    sentToday: usage.sentToday,
    dailyLimit: usage.dailyLimit,
    counts: { pending: count("PENDING", "INITIAL") + count("QUEUED", "INITIAL"), followUps: count("PENDING", "FOLLOW_UP") + count("QUEUED", "FOLLOW_UP"), sent: count("SENT"), failed: count("FAILED"), skipped: count("SKIPPED") },
    items: items.map((i) => ({ id: i.id, leadId: i.leadId, companyName: i.lead.companyName, kind: i.kind, status: i.status, reason: i.reason, body: i.body, notBefore: i.notBefore })),
  };
}

export async function setOutreachPaused(organizationId: string, paused: boolean) {
  await prisma.organizationSettings.upsert({ where: { organizationId }, create: { organizationId, outreachPaused: paused }, update: { outreachPaused: paused } });
  if (paused) {
    // O que já estava na fila de envio volta para a lista, sem sair.
    const queued = await prisma.outreachItem.findMany({ where: { organizationId, status: "QUEUED", messageId: { not: null } } });
    for (const i of queued) {
      const { count } = await prisma.whatsAppMessage.updateMany({ where: { id: i.messageId!, status: "QUEUED" }, data: { status: "FAILED", error: "Envio automático pausado" } });
      if (count) await prisma.outreachItem.update({ where: { id: i.id }, data: { status: "PENDING", messageId: null } });
    }
  }
  return outreachStatus(organizationId);
}

export async function cancelOutreachItem(organizationId: string, id: string) {
  const { count } = await prisma.outreachItem.updateMany({ where: { id, organizationId, status: "PENDING" }, data: { status: "CANCELLED", reason: "Cancelada por você" } });
  if (!count) throw notFound("Mensagem não encontrada ou já enviada");
}
