import type { WhatsAppMessage } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { AppError, badRequest, notFound } from "../lib/errors.js";
import { officeEvents } from "../office/events/office-events.js";
import { domainEvents } from "../lib/domain-events.js";
import { phoneVariants, type InboundMessage, type OutboundMedia } from "./provider.js";

/** Pedidos de descadastro reconhecidos automaticamente (resposta curta e explícita). */
const OPT_OUT = /^\s*(sair|parar|pare|stop|cancelar|descadastrar|remover|n[aã]o quero( mais)?( receber)?|n[aã]o tenho interesse|me tira( da lista)?|n[aã]o me (mande|envie) mais)\b/i;
export const isOptOut = (text: string) => OPT_OUT.test(text.trim());

const TZ = "America/Sao_Paulo";
/** Meia-noite de hoje no fuso de Brasília, como Date em UTC. */
export function startOfLocalDay(now = new Date()) {
  const local = new Date(now.toLocaleString("en-US", { timeZone: TZ }));
  const offset = now.getTime() - local.getTime();
  local.setHours(0, 0, 0, 0);
  return new Date(local.getTime() + offset);
}

export function serializeMessage(m: WhatsAppMessage) {
  return {
    id: m.id,
    conversationId: m.conversationId,
    direction: m.direction,
    body: m.body,
    status: m.status,
    error: m.error,
    sendAfter: m.sendAfter,
    sentAt: m.sentAt,
    createdAt: m.createdAt,
    mediaKind: m.mediaKind,
    mediaAssetId: m.mediaAssetId,
    automationRunId: m.automationRunId,
    fromAutomation: !!m.automationRunId,
  };
}

async function settings(organizationId: string) {
  return prisma.organizationSettings.upsert({ where: { organizationId }, create: { organizationId }, update: {} });
}

export interface QueueInput {
  leadId: string;
  body: string;
  idempotencyKey: string;
  legalBasis?: "LEGITIMATE_INTEREST" | "CONSENT";
}

/**
 * Coloca uma mensagem individual na fila de envio, aplicando todas as travas de volume e de respeito
 * ao contato. Cada chamada é um lead; o envio automático (outreach.service) passa por aqui, uma mensagem por vez.
 */
export async function queueMessage(organizationId: string, userId: string | null, input: QueueInput) {
  const existing = await prisma.whatsAppMessage.findUnique({ where: { idempotencyKey: `${organizationId}:${input.idempotencyKey}` } });
  if (existing) return { message: serializeMessage(existing), duplicate: true };

  const conn = await prisma.whatsAppConnection.findFirst({ where: { organizationId, provider: "WHATSAPP_QR" } });
  if (conn?.status !== "CONNECTED") throw new AppError(409, "WHATSAPP_DISCONNECTED", "Conecte o WhatsApp antes de enviar mensagens.");

  const lead = await prisma.lead.findFirst({ where: { id: input.leadId, organizationId, deletedAt: null } });
  if (!lead) throw notFound("Lead não encontrado");
  if (!lead.phoneE164) throw badRequest("Este lead não tem um telefone válido para WhatsApp.");

  const blocked = await prisma.suppressionList.findUnique({ where: { organizationId_phoneE164: { organizationId, phoneE164: lead.phoneE164 } } });
  if (blocked) throw new AppError(409, "SUPPRESSED", `Este contato pediu para não receber mensagens (${blocked.reason}).`);

  if (lead.consentBasis === "NONE") {
    if (!input.legalBasis) {
      throw new AppError(409, "LEGAL_BASIS_REQUIRED", "Primeiro contato: confirme a base legal para falar com esta empresa.");
    }
    await prisma.lead.update({ where: { id: lead.id }, data: { consentBasis: input.legalBasis } });
  }

  const cfg = await settings(organizationId);
  const conversation = await prisma.whatsAppConversation.upsert({
    where: { connectionId_contactPhone: { connectionId: conn.id, contactPhone: lead.phoneE164 } },
    create: { organizationId, connectionId: conn.id, contactPhone: lead.phoneE164, leadId: lead.id },
    update: { leadId: lead.id },
  });

  // O limite diário vale para prospecção: responder quem já escreveu para a empresa não é barrado.
  const hasReplied = !!conversation.lastInboundAt || (await prisma.whatsAppMessage.count({ where: { conversationId: conversation.id, direction: "INBOUND" } })) > 0;
  if (!hasReplied) {
    const today = await prisma.whatsAppMessage.count({
      where: { organizationId, direction: "OUTBOUND", status: { in: ["QUEUED", "SENT", "DELIVERED", "READ"] }, createdAt: { gte: startOfLocalDay() } },
    });
    if (today >= cfg.dailyMessageLimit) {
      throw new AppError(429, "DAILY_LIMIT", `Limite diário de ${cfg.dailyMessageLimit} mensagens de prospecção atingido. Ajuste em Configurações → Prospecção.`);
    }
  }
  if (conversation.sequencePaused) {
    throw new AppError(409, "SEQUENCE_PAUSED", "As mensagens para este contato estão interrompidas. Retome a conversa para enviar.");
  }

  // Mensagens seguidas sem resposta: protege o contato (e o número) de insistência.
  const recent = await prisma.whatsAppMessage.findMany({
    where: { conversationId: conversation.id, status: { notIn: ["FAILED", "DRAFT"] } },
    orderBy: { createdAt: "desc" },
    take: cfg.maxUnansweredMessages,
    select: { direction: true },
  });
  if (recent.length >= cfg.maxUnansweredMessages && recent.every((m) => m.direction === "OUTBOUND")) {
    throw new AppError(409, "TOO_MANY_UNANSWERED", `Já são ${cfg.maxUnansweredMessages} mensagens sem resposta para este contato. Aguarde um retorno.`);
  }

  const body = input.body.trim();
  const dup = await prisma.whatsAppMessage.findFirst({
    where: { conversationId: conversation.id, direction: "OUTBOUND", body, status: { notIn: ["FAILED"] }, createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } },
  });
  if (dup) throw new AppError(409, "DUPLICATE_MESSAGE", "Esta mesma mensagem já foi enviada para este contato nos últimos 7 dias.");

  // Fila: a próxima mensagem da organização só sai depois do intervalo mínimo.
  const last = await prisma.whatsAppMessage.findFirst({
    where: { organizationId, direction: "OUTBOUND", status: { in: ["QUEUED", "SENT", "DELIVERED", "READ"] } },
    orderBy: [{ sendAfter: { sort: "desc", nulls: "last" } }],
    select: { sendAfter: true, sentAt: true },
  });
  const lastAt = Math.max(last?.sendAfter?.getTime() ?? 0, last?.sentAt?.getTime() ?? 0);
  const sendAfter = new Date(Math.max(Date.now(), lastAt + cfg.messageIntervalSec * 1000));

  const message = await prisma.whatsAppMessage.create({
    data: {
      organizationId,
      conversationId: conversation.id,
      sentById: userId,
      direction: "OUTBOUND",
      body,
      status: "QUEUED",
      sendAfter,
      idempotencyKey: `${organizationId}:${input.idempotencyKey}`,
    },
  });
  officeEvents.publish(organizationId, "message:new", { message: serializeMessage(message), conversationId: conversation.id });
  return { message: serializeMessage(message), duplicate: false };
}

/** Depois do primeiro envio, o card anda sozinho para "Aguardando resposta". */
async function moveToAwaitingReply(organizationId: string, leadId: string) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, include: { stage: true } });
  if (!lead || !["new", "qualified", "first_contact"].includes(lead.stage.key)) return;
  const stage = await prisma.pipelineStage.findFirst({ where: { pipelineId: lead.stage.pipelineId, key: "awaiting_reply" } });
  if (!stage) return;
  await prisma.lead.update({ where: { id: leadId }, data: { stageId: stage.id } });
  await prisma.leadActivity.create({
    data: { organizationId, leadId, type: "STAGE_CHANGED", description: `Movido para ${stage.name} após o envio da mensagem`, metadata: { from: lead.stage.key, to: stage.key } },
  });
}

/** Avisa a equipe no sino quando um lead responde. */
async function notifyReply(organizationId: string, lead: { id: string; companyName: string }, body: string) {
  const members = await prisma.membership.findMany({ where: { organizationId }, select: { userId: true } });
  for (const { userId } of members) {
    const notification = await prisma.notification.create({
      data: { organizationId, userId, title: `${lead.companyName} respondeu`.slice(0, 200), body: body.slice(0, 200), link: `/mensagens?lead=${lead.id}` },
    });
    officeEvents.publish(organizationId, "notification:new", { userId, notification });
  }
}

type Sender = (organizationId: string) => Promise<{ provider: { sendText(to: string, body: string): Promise<string>; sendMedia?(to: string, media: OutboundMedia): Promise<string> } }>;

/** Monta a mídia de uma mensagem da fila (arquivo da biblioteca ou localização). */
async function outboundMedia(m: WhatsAppMessage): Promise<OutboundMedia> {
  const meta = (m.mediaMeta ?? {}) as { caption?: string; asVoice?: boolean; latitude?: number; longitude?: number; name?: string; address?: string };
  if (m.mediaKind === "LOCATION") {
    if (typeof meta.latitude !== "number" || typeof meta.longitude !== "number") throw new Error("Localização sem coordenadas");
    return { kind: "LOCATION", latitude: meta.latitude, longitude: meta.longitude, name: meta.name, address: meta.address };
  }
  const asset = m.mediaAssetId ? await prisma.mediaAsset.findFirst({ where: { id: m.mediaAssetId, organizationId: m.organizationId, deletedAt: null } }) : null;
  if (!asset?.data) throw new Error("O arquivo foi excluído da biblioteca de mídia");
  const data = Buffer.from(asset.data);
  if (m.mediaKind === "AUDIO") return { kind: "AUDIO", data, mimeType: asset.mimeType, asVoice: meta.asVoice };
  if (m.mediaKind === "DOCUMENT") return { kind: "DOCUMENT", data, mimeType: asset.mimeType, fileName: asset.name, caption: meta.caption };
  if (m.mediaKind === "IMAGE" || m.mediaKind === "VIDEO") return { kind: m.mediaKind, data, mimeType: asset.mimeType, caption: meta.caption };
  throw new Error(`Tipo de mídia desconhecido: ${m.mediaKind}`);
}

/** Despachante: envia, uma por vez, as mensagens cujo horário chegou. */
export async function dispatchDue(getProvider: Sender) {
  const due = await prisma.whatsAppMessage.findMany({
    where: { status: "QUEUED", direction: "OUTBOUND", sendAfter: { lte: new Date() } },
    orderBy: { sendAfter: "asc" },
    take: 10,
    include: { conversation: true },
  });
  for (const m of due) {
    // Trava otimista: só quem muda QUEUED → SENT (via updateMany) envia; evita envio duplo.
    const claimed = await prisma.whatsAppMessage.updateMany({ where: { id: m.id, status: "QUEUED" }, data: { status: "DRAFT" } });
    if (claimed.count === 0) continue;
    try {
      if (m.conversation.sequencePaused) throw new Error("Sequência interrompida antes do envio");
      const blocked = await prisma.suppressionList.findUnique({ where: { organizationId_phoneE164: { organizationId: m.organizationId, phoneE164: m.conversation.contactPhone } } });
      if (blocked) throw new Error("Contato entrou na lista de bloqueio antes do envio");
      const { provider } = await getProvider(m.organizationId);
      let externalId: string;
      if (m.mediaKind) {
        if (!provider.sendMedia) throw new Error("A conexão atual do WhatsApp não envia este tipo de mídia");
        externalId = await provider.sendMedia(m.conversation.contactPhone, await outboundMedia(m));
      } else {
        externalId = await provider.sendText(m.conversation.contactPhone, m.body);
      }
      const sent = await prisma.whatsAppMessage.update({ where: { id: m.id }, data: { status: "SENT", externalId, sentAt: new Date() } });
      await prisma.whatsAppConversation.update({ where: { id: m.conversationId }, data: { lastMessageAt: new Date() } });
      if (m.conversation.leadId) {
        await prisma.$transaction([
          prisma.leadActivity.create({
            data: { organizationId: m.organizationId, leadId: m.conversation.leadId, actorId: m.sentById, type: "MESSAGE_SENT", description: "Mensagem enviada pelo WhatsApp", metadata: { messageId: m.id } },
          }),
          prisma.lead.update({ where: { id: m.conversation.leadId }, data: { lastContactAt: new Date() } }),
        ]);
        await moveToAwaitingReply(m.organizationId, m.conversation.leadId);
      }
      officeEvents.publish(m.organizationId, "message:updated", { message: serializeMessage(sent), conversationId: m.conversationId });
    } catch (err) {
      if (m.conversation.leadId && /n[aã]o tem WhatsApp/i.test((err as Error).message)) {
        await prisma.lead.update({ where: { id: m.conversation.leadId }, data: { hasWhatsapp: false } });
      }
      const failed = await prisma.whatsAppMessage.update({ where: { id: m.id }, data: { status: "FAILED", error: (err as Error).message.slice(0, 500) } });
      officeEvents.publish(m.organizationId, "message:updated", { message: serializeMessage(failed), conversationId: m.conversationId });
      if (m.automationRunId) domainEvents.emit("whatsapp.message_failed", { organizationId: m.organizationId, messageId: m.id, automationRunId: m.automationRunId, error: (err as Error).message.slice(0, 500) });
      logger.warn({ err: (err as Error).message, messageId: m.id }, "falha no envio de WhatsApp");
    }
  }
}

/**
 * Mensagem recebida. Por privacidade, só guarda conversas com leads do CRM ou conversas já abertas
 * pelo sistema; chats pessoais do número conectado não são armazenados.
 */
export async function handleInbound(organizationId: string, connectionId: string, msg: InboundMessage) {
  if (!msg.fromE164) return;
  // O WhatsApp pode informar o celular sem o nono dígito: procura pelas duas formas.
  const variants = phoneVariants(msg.fromE164);
  let conversation = await prisma.whatsAppConversation.findFirst({ where: { connectionId, contactPhone: { in: variants } }, orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } } });
  let lead = conversation?.leadId ? await prisma.lead.findFirst({ where: { id: conversation.leadId, deletedAt: null } }) : null;
  lead ??= await prisma.lead.findFirst({ where: { organizationId, phoneE164: { in: variants }, deletedAt: null } });
  // Contato desconhecido só vira lead se uma automação ativa pedir isso explicitamente. Vale também
  // para quem já tinha conversa mas teve o lead excluído do CRM (ele volta a ser atendido).
  let leadCreated = false;
  if (!lead && (await automationAcceptsNewContacts(organizationId))) {
    lead = await createLeadFromContact(organizationId, msg.fromE164, msg.pushName);
    leadCreated = !!lead;
  }
  if (conversation && lead && conversation.leadId !== lead.id) {
    conversation = await prisma.whatsAppConversation.update({ where: { id: conversation.id }, data: { leadId: lead.id } });
  }
  const phone = conversation?.contactPhone ?? lead?.phoneE164 ?? msg.fromE164;
  if (!conversation && !lead) return;
  const isFirst = !conversation?.lastInboundAt && (!conversation || (await prisma.whatsAppMessage.count({ where: { conversationId: conversation.id, direction: "INBOUND" } })) === 0);
  if (!conversation) {
    try {
      conversation = await prisma.whatsAppConversation.create({ data: { organizationId, connectionId, contactPhone: phone, leadId: lead?.id } });
    } catch (err) {
      // Outra mensagem do mesmo contato abriu a conversa no mesmo instante: usa aquela.
      if ((err as { code?: string }).code !== "P2002") throw err;
      conversation = await prisma.whatsAppConversation.findUniqueOrThrow({ where: { connectionId_contactPhone: { connectionId, contactPhone: phone } } });
    }
  }

  let message;
  try {
    message = await prisma.whatsAppMessage.create({
      data: { organizationId, conversationId: conversation.id, direction: "INBOUND", body: msg.body.slice(0, 4096), status: "RECEIVED", externalId: msg.externalId, sentAt: msg.timestamp },
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return; // já registrada
    throw err;
  }
  await prisma.whatsAppConversation.update({
    where: { id: conversation.id },
    data: { lastMessageAt: msg.timestamp, lastInboundAt: msg.timestamp, unreadCount: { increment: 1 } },
  });
  if (lead) {
    await prisma.$transaction([
      prisma.leadActivity.create({ data: { organizationId, leadId: lead.id, type: "REPLY_RECEIVED", description: "Resposta recebida no WhatsApp", metadata: { messageId: message.id } } }),
      prisma.lead.update({ where: { id: lead.id }, data: { lastContactAt: msg.timestamp } }),
    ]);
    await notifyReply(organizationId, lead, msg.body);
  }

  const optOut = isOptOut(msg.body);
  if (optOut) {
    await suppress(organizationId, null, phone, "Pediu para não receber mensagens (resposta automática detectada)", "opt_out");
    if (lead) {
      await prisma.leadActivity.create({ data: { organizationId, leadId: lead.id, type: "LEAD_UPDATED", description: "Pediu para não receber mensagens — contato bloqueado" } });
    }
  }
  officeEvents.publish(organizationId, "message:new", { message: serializeMessage(message), conversationId: conversation.id });
  if (lead) {
    domainEvents.emit("whatsapp.inbound", { organizationId, leadId: lead.id, conversationId: conversation.id, messageId: message.id, body: msg.body, isFirst, optOut, leadCreated });
  }
}

/** Há automação ativa que reage a contatos ainda não cadastrados? */
async function automationAcceptsNewContacts(organizationId: string) {
  const active = await prisma.automation.findMany({ where: { organizationId, status: "ACTIVE", deletedAt: null, publishedVersionId: { not: null } }, select: { publishedVersionId: true } });
  if (!active.length) return false;
  const versions = await prisma.automationVersion.findMany({
    where: { id: { in: active.map((a) => a.publishedVersionId!) }, triggerType: { in: ["trigger.first_message", "trigger.message_received"] } },
    select: { triggerType: true, triggerConfig: true },
  });
  return versions.some((v) => {
    const cfg = v.triggerConfig as { createLead?: boolean; existingLead?: string };
    return v.triggerType === "trigger.first_message" ? cfg.createLead !== false : cfg.existingLead !== "existing";
  });
}

/** Cadastra no CRM quem iniciou a conversa (base legal: o próprio contato procurou a empresa). */
async function createLeadFromContact(organizationId: string, phoneE164: string, pushName?: string) {
  const pipeline = await prisma.pipeline.findFirst({ where: { organizationId, isDefault: true }, include: { stages: { orderBy: { position: "asc" }, take: 1 } } });
  if (!pipeline?.stages[0]) return null;
  const source = await prisma.leadSource.upsert({
    where: { organizationId_type_label: { organizationId, type: "MANUAL", label: "WhatsApp (contato recebido)" } },
    create: { organizationId, type: "MANUAL", label: "WhatsApp (contato recebido)" },
    update: {},
  });
  const name = pushName?.trim().slice(0, 120) || null;
  return prisma.lead.create({
    data: {
      organizationId,
      pipelineId: pipeline.id,
      stageId: pipeline.stages[0].id,
      sourceId: source.id,
      companyName: name ?? phoneE164,
      contactName: name,
      phone: phoneE164,
      phoneE164,
      hasWhatsapp: true,
      consentBasis: "CONSENT",
      activities: { create: { organizationId, type: "LEAD_CREATED", description: "Cadastrado ao enviar mensagem no WhatsApp", metadata: { consent: "contato iniciado pelo cliente" } } },
    },
  });
}

/**
 * Mensagem escrita no celular conectado. Espera alguns segundos para separar dos envios da própria
 * plataforma (que chegam pelo mesmo evento) e registra só em conversas já existentes.
 */
export async function handleOwnMessage(organizationId: string, connectionId: string, msg: InboundMessage, delayMs = 4000) {
  if (!msg.fromE164) return;
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  if (await prisma.whatsAppMessage.findUnique({ where: { externalId: msg.externalId }, select: { id: true } })) return;
  const conversation = await prisma.whatsAppConversation.findFirst({ where: { connectionId, contactPhone: { in: phoneVariants(msg.fromE164) } } });
  if (!conversation) return;
  let message;
  try {
    message = await prisma.whatsAppMessage.create({
      data: { organizationId, conversationId: conversation.id, direction: "OUTBOUND", body: msg.body.slice(0, 4096), status: "SENT", externalId: msg.externalId, sentAt: msg.timestamp },
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return;
    throw err;
  }
  await prisma.whatsAppConversation.update({ where: { id: conversation.id }, data: { lastMessageAt: msg.timestamp } });
  officeEvents.publish(organizationId, "message:new", { message: serializeMessage(message), conversationId: conversation.id });
  if (conversation.leadId) domainEvents.emit("whatsapp.human_outbound", { organizationId, leadId: conversation.leadId, conversationId: conversation.id, messageId: message.id });
}

export async function handleDelivery(organizationId: string, u: { externalId: string; status: "DELIVERED" | "READ" | "FAILED" }) {
  const m = await prisma.whatsAppMessage.findFirst({ where: { externalId: u.externalId, organizationId } });
  if (!m || m.status === "READ") return;
  const updated = await prisma.whatsAppMessage.update({ where: { id: m.id }, data: { status: u.status } });
  officeEvents.publish(organizationId, "message:updated", { message: serializeMessage(updated), conversationId: m.conversationId });
}

/** Lista de bloqueio: interrompe a conversa e cancela o que estiver na fila. */
export async function suppress(organizationId: string, userId: string | null, phoneE164: string, reason: string, source: string) {
  await prisma.suppressionList.upsert({
    where: { organizationId_phoneE164: { organizationId, phoneE164 } },
    create: { organizationId, phoneE164, reason, source, createdById: userId },
    update: {},
  });
  const convs = await prisma.whatsAppConversation.findMany({ where: { organizationId, contactPhone: phoneE164 }, select: { id: true } });
  await prisma.whatsAppConversation.updateMany({ where: { organizationId, contactPhone: phoneE164 }, data: { sequencePaused: true } });
  await prisma.whatsAppMessage.updateMany({
    where: { conversationId: { in: convs.map((c) => c.id) }, status: "QUEUED" },
    data: { status: "FAILED", error: "Cancelada: contato na lista de bloqueio" },
  });
  // Descadastro encerra na hora as automações do contato.
  const runs = await prisma.automationRun.findMany({ where: { organizationId, status: { in: ["RUNNING", "WAITING"] }, lead: { phoneE164: { in: phoneVariants(phoneE164) } } }, select: { id: true } });
  if (runs.length) {
    const ids = runs.map((r) => r.id);
    await prisma.automationRun.updateMany({ where: { id: { in: ids } }, data: { status: "CANCELLED", outcome: "opted_out", waitingFor: null, completedAt: new Date(), error: "Contato pediu para não receber mensagens" } });
    await prisma.automationJob.updateMany({ where: { runId: { in: ids }, status: "PENDING" }, data: { status: "CANCELLED" } });
    await prisma.automationLock.deleteMany({ where: { runId: { in: ids } } });
  }
}

export async function setConversationPaused(organizationId: string, conversationId: string, paused: boolean) {
  const conv = await prisma.whatsAppConversation.findFirst({ where: { id: conversationId, organizationId } });
  if (!conv) throw notFound("Conversa não encontrada");
  await prisma.whatsAppConversation.update({ where: { id: conversationId }, data: { sequencePaused: paused } });
  if (paused) {
    await prisma.whatsAppMessage.updateMany({ where: { conversationId, status: "QUEUED" }, data: { status: "FAILED", error: "Cancelada: sequência interrompida" } });
  }
  return { paused };
}

export async function listConversations(organizationId: string) {
  const convs = await prisma.whatsAppConversation.findMany({
    where: { organizationId },
    orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
    take: 200,
    include: {
      lead: { select: { id: true, companyName: true, city: true, niche: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  return convs.map((c) => ({
    id: c.id,
    contactPhone: c.contactPhone,
    lead: c.lead,
    unreadCount: c.unreadCount,
    sequencePaused: c.sequencePaused,
    lastMessageAt: c.lastMessageAt,
    lastMessage: c.messages[0] ? serializeMessage(c.messages[0]) : null,
  }));
}

/** Conversa de um lead (abre a central direto pelo card do CRM). */
export async function conversationForLead(organizationId: string, leadId: string) {
  const lead = await prisma.lead.findFirst({ where: { id: leadId, organizationId, deletedAt: null }, select: { id: true, phoneE164: true } });
  if (!lead) throw notFound("Lead não encontrado");
  if (!lead.phoneE164) return null;
  return prisma.whatsAppConversation.findFirst({ where: { organizationId, contactPhone: lead.phoneE164 }, select: { id: true } });
}

export async function getMessages(organizationId: string, conversationId: string) {
  const conv = await prisma.whatsAppConversation.findFirst({
    where: { id: conversationId, organizationId },
    include: { lead: { select: { id: true, companyName: true, phone: true, city: true, niche: true, website: true, consentBasis: true, stage: { select: { name: true } } } } },
  });
  if (!conv) throw notFound("Conversa não encontrada");
  const messages = await prisma.whatsAppMessage.findMany({ where: { conversationId }, orderBy: { createdAt: "asc" }, take: 500 });
  if (conv.unreadCount > 0) await prisma.whatsAppConversation.update({ where: { id: conversationId }, data: { unreadCount: 0 } });
  const blocked = await prisma.suppressionList.findUnique({ where: { organizationId_phoneE164: { organizationId, phoneE164: conv.contactPhone } } });
  return {
    conversation: { id: conv.id, contactPhone: conv.contactPhone, lead: conv.lead, sequencePaused: conv.sequencePaused, blocked: !!blocked },
    messages: messages.map(serializeMessage),
  };
}

/** Rascunhos preparados pelo Writer para o lead (só texto, nunca enviados automaticamente). */
export async function draftsForLead(organizationId: string, leadId: string) {
  const acts = await prisma.leadActivity.findMany({
    where: { organizationId, leadId, type: "MESSAGE_PREPARED" },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { id: true, createdAt: true, metadata: true },
  });
  return acts.map((a) => ({ id: a.id, createdAt: a.createdAt, body: (a.metadata as { body?: string }).body ?? "" })).filter((d) => d.body);
}

export async function listSuppression(organizationId: string) {
  return prisma.suppressionList.findMany({ where: { organizationId }, orderBy: { createdAt: "desc" }, take: 500 });
}

export async function removeSuppression(organizationId: string, id: string) {
  const row = await prisma.suppressionList.findFirst({ where: { id, organizationId } });
  if (!row) throw notFound();
  await prisma.suppressionList.delete({ where: { id } });
  if (row.phoneE164) await prisma.whatsAppConversation.updateMany({ where: { organizationId, contactPhone: row.phoneE164 }, data: { sequencePaused: false } });
}

export async function todayUsage(organizationId: string) {
  const cfg = await settings(organizationId);
  const sent = await prisma.whatsAppMessage.count({
    where: { organizationId, direction: "OUTBOUND", status: { in: ["QUEUED", "SENT", "DELIVERED", "READ"] }, createdAt: { gte: startOfLocalDay() } },
  });
  const queued = await prisma.whatsAppMessage.count({ where: { organizationId, status: "QUEUED" } });
  return { sentToday: sent, dailyLimit: cfg.dailyMessageLimit, intervalSec: cfg.messageIntervalSec, maxUnanswered: cfg.maxUnansweredMessages, queued };
}
