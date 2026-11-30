/**
 * Camada de integração independente do provedor. Hoje: QR Code (Baileys, protocolo do WhatsApp Web).
 * Amanhã: WhatsApp Business Cloud API, implementando a mesma interface.
 */
export interface InboundMessage {
  externalId: string;
  /** Telefone em E.164 (+5511…), quando o WhatsApp informa. */
  fromE164: string | null;
  /** Identificador bruto do contato no provedor (jid). */
  chatId: string;
  body: string;
  timestamp: Date;
  pushName?: string;
}

export interface ProviderEvents {
  onQr(qr: string): void;
  onOpen(info: { phoneE164: string | null; name?: string }): void;
  /** loggedOut = o usuário desconectou pelo celular (sessão inválida, precisa de novo QR). */
  onClose(info: { loggedOut: boolean; reason: string }): void;
  onMessage(msg: InboundMessage): void;
  onDelivery(update: { externalId: string; status: "DELIVERED" | "READ" | "FAILED" }): void;
  onLog(level: "info" | "warn" | "error", message: string): void;
}

export interface WhatsAppProvider {
  start(): Promise<void>;
  /** Envia texto e devolve o id da mensagem no provedor. */
  sendText(toE164: string, body: string): Promise<string>;
  /** Quais destes telefones têm conta no WhatsApp (não envia nada). */
  checkNumbers(phonesE164: string[]): Promise<Set<string>>;
  /** Encerra a sessão no WhatsApp (o aparelho deixa de aparecer em "aparelhos conectados"). */
  logout(): Promise<void>;
  /** Fecha a conexão local sem invalidar a sessão (usado ao desligar o servidor). */
  stop(): Promise<void>;
}

export type ProviderFactory = (connectionId: string, events: ProviderEvents) => WhatsAppProvider;

/** "5511999999999@s.whatsapp.net" → "+5511999999999". Ids @lid (anônimos) não viram telefone. */
export function jidToE164(jid: string | null | undefined): string | null {
  if (!jid || !jid.endsWith("@s.whatsapp.net")) return null;
  const digits = jid.split("@")[0]!.split(":")[0]!.replace(/\D/g, "");
  return digits.length >= 10 ? `+${digits}` : null;
}

/**
 * Celulares brasileiros aparecem no WhatsApp com ou sem o nono dígito. Devolve as duas formas.
 * Fixos (começam com 2 a 5) têm uma forma só.
 */
export function phoneVariants(e164: string): string[] {
  const com = /^\+55(\d{2})9([6-9]\d{7})$/.exec(e164);
  if (com) return [e164, `+55${com[1]}${com[2]}`];
  const sem = /^\+55(\d{2})([6-9]\d{7})$/.exec(e164);
  if (sem) return [e164, `+55${sem[1]}9${sem[2]}`];
  return [e164];
}

export const e164ToJid = (e164: string) => `${e164.replace(/\D/g, "")}@s.whatsapp.net`;
