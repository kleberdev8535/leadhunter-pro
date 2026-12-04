import { getContentType, normalizeMessageContent, type proto } from "baileys";

/** Eventos técnicos do WhatsApp que chegam como mensagem mas não são algo que o cliente escreveu. */
const IGNORED = new Set([
  "protocolMessage",
  "reactionMessage",
  "encReactionMessage",
  "senderKeyDistributionMessage",
  "pollUpdateMessage",
  "keepInChatMessage",
  "pinInChatMessage",
  "messageContextInfo",
]);

const first = (...values: (string | null | undefined)[]) => values.find((v) => typeof v === "string" && v.trim() !== "") ?? null;

/**
 * Texto de uma mensagem recebida. Abre os envelopes (mensagens temporárias, visualização única,
 * mensagem editada) e reconhece respostas de botão e lista. Mídia sem legenda vira um rótulo.
 * Devolve null só para eventos técnicos (reação, apagar mensagem, troca de chaves).
 */
export function readIncoming(message: proto.IMessage | null | undefined): { type: string; body: string } | null {
  const m = normalizeMessageContent(message);
  const type = getContentType(m);
  if (!m || !type || IGNORED.has(type)) return null;
  const text = first(
    m.conversation,
    m.extendedTextMessage?.text,
    m.imageMessage?.caption,
    m.videoMessage?.caption,
    m.documentMessage?.caption,
    m.buttonsResponseMessage?.selectedDisplayText,
    m.templateButtonReplyMessage?.selectedDisplayText,
    m.listResponseMessage?.title,
    m.interactiveResponseMessage?.body?.text,
  );
  if (text) return { type, body: text };
  if (m.audioMessage) return { type, body: m.audioMessage.ptt ? "[Mensagem de voz]" : "[Áudio]" };
  if (m.imageMessage) return { type, body: "[Imagem]" };
  if (m.videoMessage || m.ptvMessage) return { type, body: "[Vídeo]" };
  if (m.documentMessage) return { type, body: `[Documento${m.documentMessage.fileName ? `: ${m.documentMessage.fileName}` : ""}]` };
  if (m.stickerMessage) return { type, body: "[Figurinha]" };
  if (m.locationMessage || m.liveLocationMessage) return { type, body: "[Localização]" };
  if (m.contactMessage || m.contactsArrayMessage) return { type, body: "[Contato]" };
  // Tipo novo ou raro: registra mesmo assim, para a conversa não sumir.
  return { type, body: "[Mensagem]" };
}
