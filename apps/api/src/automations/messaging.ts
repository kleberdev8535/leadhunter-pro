import type { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { officeEvents } from "../office/events/office-events.js";
import { serializeMessage, startOfLocalDay } from "../whatsapp/messages.service.js";
import { DeferError, PermanentError, RetryableError } from "./errors.js";
import { businessWindow, fitWindow, startOfNextLocalDay } from "./schedule.js";
import type { AutomationSettings } from "./settings.js";

export type AutoMessageKind = "TEXT" | "IMAGE" | "AUDIO" | "VIDEO" | "DOCUMENT" | "LOCATION";

export interface AutoMessage {
  kind: AutoMessageKind;
  /** Texto (ou legenda / descrição da mídia, mostrada na Central de Mensagens e no histórico da IA). */
  body: string;
  mediaAssetId?: string;
  meta?: Prisma.InputJsonValue;
}

/** Mensagens com menos de 2 minutos entre si contam como um único contato ("toque"). */
const TOUCH_GAP_MS = 2 * 60_000;
const BURST_GAP_MS = 3000;

/**
 * Coloca na fila uma mensagem de automação. Aplica as mesmas travas da plataforma — conexão, lista de
 * bloqueio, conversa interrompida, limite diário, horário comercial, contatos seguidos sem resposta —
 * e o limite de mensagens por execução. O despachante existente (dispatchDue) faz o envio.
 */
export async function queueAutomationMessage(
  run: { id: string; organizationId: string; leadId: string; isTest: boolean },
  settings: AutomationSettings,
  msg: AutoMessage,
  idempotencyKey: string,
): Promise<{ messageId: string; duplicate: boolean }> {
  const organizationId = run.organizationId;
  const key = `${organizationId}:auto:${idempotencyKey}`.slice(0, 100);
  const existing = await prisma.whatsAppMessage.findUnique({ where: { idempotencyKey: key }, select: { id: true } });
  if (existing) return { messageId: existing.id, duplicate: true };

  const conn = await prisma.whatsAppConnection.findFirst({ where: { organizationId, provider: "WHATSAPP_QR" } });
  if (conn?.status !== "CONNECTED") throw new RetryableError("O WhatsApp está desconectado. A mensagem sai assim que reconectar.");

  const lead = await prisma.lead.findFirst({ where: { id: run.leadId, organizationId, deletedAt: null } });
  if (!lead) throw new PermanentError("O lead foi excluído.", "lead_deleted");
  if (!lead.phoneE164) throw new PermanentError("O lead não tem um telefone válido para WhatsApp.", "no_phone");
  if (lead.hasWhatsapp === false) throw new PermanentError("Este telefone não tem WhatsApp.", "no_whatsapp");

  const blocked = await prisma.suppressionList.findUnique({ where: { organizationId_phoneE164: { organizationId, phoneE164: lead.phoneE164 } } });
  if (blocked) throw new PermanentError(`O contato pediu para não receber mensagens (${blocked.reason}).`, "opted_out");

  if (msg.mediaAssetId) {
    const asset = await prisma.mediaAsset.findFirst({ where: { id: msg.mediaAssetId, organizationId, deletedAt: null }, select: { id: true } });
    if (!asset) throw new PermanentError("O arquivo deste módulo foi excluído da biblioteca de mídia.");
  }

  const cfg = await prisma.organizationSettings.upsert({ where: { organizationId }, create: { organizationId }, update: {} });
  // Execuções de teste (número autorizado escolhido por você) podem rodar fora do horário comercial.
  if (settings.respectBusinessHours && !run.isTest) {
    const allowed = fitWindow(new Date(), businessWindow(cfg));
    if (allowed.getTime() > Date.now() + 1000) throw new DeferError("Fora do horário comercial: a mensagem sai no início da próxima janela.", allowed);
  }
  const conversation = await prisma.whatsAppConversation.upsert({
    where: { connectionId_contactPhone: { connectionId: conn.id, contactPhone: lead.phoneE164 } },
    create: { organizationId, connectionId: conn.id, contactPhone: lead.phoneE164, leadId: lead.id },
    update: { leadId: lead.id },
  });
  if (conversation.sequencePaused) throw new PermanentError("As mensagens para este contato estão interrompidas na Central de Mensagens.", "paused");

  const sentByRun = await prisma.whatsAppMessage.count({ where: { automationRunId: run.id, status: { notIn: ["FAILED", "DRAFT"] } } });
  if (sentByRun >= settings.maxMessagesPerRun) throw new PermanentError(`Limite de ${settings.maxMessagesPerRun} mensagens por execução atingido (Configurações da automação).`, "message_limit");

  // Contatos seguidos sem resposta (mensagens próximas contam como um só contato).
  const lastInbound = await prisma.whatsAppMessage.findFirst({ where: { conversationId: conversation.id, direction: "INBOUND" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });

  // O limite diário protege a prospecção (quem nunca escreveu). Quem falou com a empresa (ex.: veio
  // de um anúncio) é sempre atendido: barrar no meio da conversa deixaria o cliente sem resposta.
  if (!lastInbound) {
    const today = await prisma.whatsAppMessage.count({
      where: { organizationId, direction: "OUTBOUND", status: { in: ["QUEUED", "SENT", "DELIVERED", "READ"] }, createdAt: { gte: startOfLocalDay() } },
    });
    if (today >= cfg.dailyMessageLimit) {
      throw new DeferError(`Limite diário de ${cfg.dailyMessageLimit} mensagens de prospecção atingido: continua amanhã.`, fitWindow(startOfNextLocalDay(), settings.respectBusinessHours ? businessWindow(cfg) : {}));
    }
  }
  const unanswered = await prisma.whatsAppMessage.findMany({
    where: { conversationId: conversation.id, direction: "OUTBOUND", status: { notIn: ["FAILED", "DRAFT"] }, createdAt: { gt: lastInbound?.createdAt ?? new Date(0) } },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true, sendAfter: true },
  });
  let touches = 0;
  let prev = 0;
  for (const m of unanswered) {
    const t = (m.sendAfter ?? m.createdAt).getTime();
    if (!touches || t - prev > TOUCH_GAP_MS) touches++;
    prev = t;
  }
  const last = unanswered.at(-1);
  const lastAt = last ? (last.sendAfter ?? last.createdAt).getTime() : 0;
  const sameTouch = last && Math.max(Date.now(), lastAt) - lastAt <= TOUCH_GAP_MS;
  if (!sameTouch && touches >= cfg.maxUnansweredMessages) {
    throw new PermanentError(`Já são ${touches} contatos seguidos sem resposta (limite em Configurações → Prospecção).`, "unanswered_limit");
  }

  if (lead.consentBasis === "NONE") {
    await prisma.lead.update({ where: { id: lead.id }, data: { consentBasis: "LEGITIMATE_INTEREST" } });
    await prisma.leadActivity.create({ data: { organizationId, leadId: lead.id, type: "LEAD_UPDATED", description: "Base legal registrada: interesse legítimo (primeiro contato por automação)", metadata: { automationRunId: run.id } } });
  }

  // Ordem e ritmo: mensagens do mesmo contato saem em sequência curta; o primeiro contato com quem
  // nunca respondeu respeita o intervalo mínimo da organização.
  let sendAfter: Date;
  if (sameTouch) {
    sendAfter = new Date(Math.max(Date.now(), lastAt + BURST_GAP_MS));
  } else if (!lastInbound) {
    const lastOrg = await prisma.whatsAppMessage.findFirst({
      where: { organizationId, direction: "OUTBOUND", status: { in: ["QUEUED", "SENT", "DELIVERED", "READ"] } },
      orderBy: [{ sendAfter: { sort: "desc", nulls: "last" } }],
      select: { sendAfter: true, sentAt: true },
    });
    const lastOrgAt = Math.max(lastOrg?.sendAfter?.getTime() ?? 0, lastOrg?.sentAt?.getTime() ?? 0);
    sendAfter = new Date(Math.max(Date.now(), lastOrgAt + cfg.messageIntervalSec * 1000));
  } else {
    sendAfter = new Date();
  }

  try {
    const message = await prisma.whatsAppMessage.create({
      data: {
        organizationId,
        conversationId: conversation.id,
        direction: "OUTBOUND",
        body: msg.body.slice(0, 4096) || "[mídia]",
        status: "QUEUED",
        sendAfter,
        idempotencyKey: key,
        automationRunId: run.id,
        mediaKind: msg.kind === "TEXT" ? null : msg.kind,
        mediaAssetId: msg.mediaAssetId ?? null,
        mediaMeta: msg.meta ?? undefined,
      },
    });
    officeEvents.publish(organizationId, "message:new", { message: serializeMessage(message), conversationId: conversation.id });
    return { messageId: message.id, duplicate: false };
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      const dup = await prisma.whatsAppMessage.findUnique({ where: { idempotencyKey: key }, select: { id: true } });
      if (dup) return { messageId: dup.id, duplicate: true };
    }
    throw err;
  }
}
