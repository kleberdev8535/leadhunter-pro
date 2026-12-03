import makeWASocket, { Browsers, DisconnectReason, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, type WASocket } from "baileys";
import pino from "pino";
import { phoneVariants, e164ToJid, jidToE164, type OutboundMedia, type ProviderEvents, type WhatsAppProvider } from "../provider.js";
import { usePostgresAuthState } from "./auth-state.js";

const silent = pino({ level: "silent" });

type WaContent = {
  conversation?: string | null;
  extendedTextMessage?: { text?: string | null } | null;
  imageMessage?: { caption?: string | null } | null;
  videoMessage?: { caption?: string | null } | null;
  documentMessage?: { caption?: string | null; fileName?: string | null } | null;
  audioMessage?: { ptt?: boolean | null } | null;
  stickerMessage?: unknown;
  locationMessage?: unknown;
} | null | undefined;

function textOf(m: WaContent) {
  return m?.conversation ?? m?.extendedTextMessage?.text ?? m?.imageMessage?.caption ?? m?.videoMessage?.caption ?? m?.documentMessage?.caption ?? null;
}

/** Mídia sem texto: registra um rótulo para a conversa e os agentes saberem que o cliente respondeu. */
function mediaLabel(m: WaContent) {
  if (m?.audioMessage) return m.audioMessage.ptt ? "[Mensagem de voz]" : "[Áudio]";
  if (m?.imageMessage) return "[Imagem]";
  if (m?.videoMessage) return "[Vídeo]";
  if (m?.documentMessage) return `[Documento${m.documentMessage.fileName ? `: ${m.documentMessage.fileName}` : ""}]`;
  if (m?.stickerMessage) return "[Figurinha]";
  if (m?.locationMessage) return "[Localização]";
  return null;
}

/**
 * Conexão por QR Code via Baileys (protocolo do WhatsApp Web). Não é a API oficial da Meta:
 * o uso precisa ser moderado e individual para não colocar o número em risco.
 */
export class BaileysProvider implements WhatsAppProvider {
  private sock: WASocket | null = null;
  private stopped = false;
  private lastUnreadableLog = 0;

  constructor(
    private readonly connectionId: string,
    private readonly events: ProviderEvents,
  ) {}

  async start() {
    this.stopped = false;
    const { state, saveCreds } = await usePostgresAuthState(this.connectionId);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
    const sock = makeWASocket({
      version,
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, silent) },
      logger: silent,
      browser: Browsers.ubuntu("LeadHunter Pro"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      // Não baixa o histórico antigo: só interessa o que chega daqui em diante.
      shouldSyncHistoryMessage: () => false,
    });
    this.sock = sock;

    sock.ev.on("creds.update", () => void saveCreds());

    sock.ev.on("connection.update", (u) => {
      if (u.qr) this.events.onQr(u.qr);
      if (u.connection === "open") {
        this.events.onOpen({ phoneE164: jidToE164(sock.user?.id ?? null), name: sock.user?.name ?? undefined });
      }
      if (u.connection === "close") {
        const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        const reason = code ? `${DisconnectReason[code] ?? "desconhecido"} (${code})` : (u.lastDisconnect?.error?.message ?? "conexão encerrada");
        if (!this.stopped) this.events.onClose({ loggedOut, reason });
      }
    });

    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify") return;
      for (const m of messages) {
        const jid = m.key.remoteJid ?? "";
        // Ignora grupos, status e canais.
        if (jid.endsWith("@g.us") || jid === "status@broadcast" || jid.endsWith("@newsletter")) continue;
        // 2 = CIPHERTEXT: a mensagem chegou mas não foi possível descriptografar (chaves da sessão fora de sincronia).
        if (m.messageStubType === 2 && !m.key.fromMe) {
          if (Date.now() - this.lastUnreadableLog > 60_000) {
            this.lastUnreadableLog = Date.now();
            this.events.onLog("warn", "Chegou uma mensagem que não pôde ser lida (chaves de criptografia da sessão). Se repetir, desconecte e conecte o WhatsApp de novo pelo QR Code.");
          }
          continue;
        }
        const body = textOf(m.message as never) ?? mediaLabel(m.message as never);
        if (!body || !m.key.id) continue;
        const msg = {
          externalId: m.key.id,
          fromE164: jidToE164(jid) ?? jidToE164(m.key.remoteJidAlt),
          chatId: jid,
          body,
          timestamp: new Date(Number(m.messageTimestamp ?? Date.now() / 1000) * 1000),
          pushName: m.pushName ?? undefined,
        };
        // Enviada por mim: pode ser a própria plataforma (já registrada) ou alguém digitando no celular.
        if (m.key.fromMe) this.events.onOwnMessage?.(msg);
        else this.events.onMessage(msg);
      }
    });

    sock.ev.on("messages.update", (updates) => {
      for (const { key, update } of updates) {
        if (!key.fromMe || !key.id || update.status == null) continue;
        // 3 = entregue, 4 = lida, 0 = erro (enum WebMessageInfo.Status)
        const status = update.status >= 4 ? "READ" : update.status === 3 ? "DELIVERED" : update.status === 0 ? "FAILED" : null;
        if (status) this.events.onDelivery({ externalId: key.id, status });
      }
    });
  }

  async sendText(toE164: string, body: string) {
    if (!this.sock) throw new Error("WhatsApp não conectado");
    const jid = e164ToJid(toE164);
    const [exists] = (await this.sock.onWhatsApp(jid)) ?? [];
    if (!exists?.exists) throw new Error("Este número não tem WhatsApp");
    const sent = await this.sock.sendMessage(exists.jid, { text: body });
    if (!sent?.key.id) throw new Error("O WhatsApp não confirmou o envio");
    return sent.key.id;
  }

  async sendMedia(toE164: string, media: OutboundMedia) {
    if (!this.sock) throw new Error("WhatsApp não conectado");
    const [exists] = (await this.sock.onWhatsApp(e164ToJid(toE164))) ?? [];
    if (!exists?.exists) throw new Error("Este número não tem WhatsApp");
    let content: Parameters<WASocket["sendMessage"]>[1];
    switch (media.kind) {
      case "IMAGE":
        content = { image: media.data, mimetype: media.mimeType, caption: media.caption || undefined };
        break;
      case "VIDEO":
        content = { video: media.data, mimetype: media.mimeType, caption: media.caption || undefined };
        break;
      case "AUDIO":
        content = { audio: media.data, mimetype: media.asVoice ? "audio/ogg; codecs=opus" : media.mimeType, ptt: !!media.asVoice };
        break;
      case "DOCUMENT":
        content = { document: media.data, mimetype: media.mimeType, fileName: media.fileName, caption: media.caption || undefined };
        break;
      case "LOCATION":
        content = { location: { degreesLatitude: media.latitude, degreesLongitude: media.longitude, name: media.name, address: media.address } };
        break;
    }
    const sent = await this.sock.sendMessage(exists.jid, content);
    if (!sent?.key.id) throw new Error("O WhatsApp não confirmou o envio");
    return sent.key.id;
  }

  async checkNumbers(phonesE164: string[]) {
    if (!this.sock) throw new Error("WhatsApp não conectado");
    const results = await this.sock.onWhatsApp(...phonesE164.map(e164ToJid));
    // Sem resposta não é o mesmo que "não tem WhatsApp": não grava resultado errado.
    if (!results) throw new Error("O WhatsApp não respondeu à verificação. Tente de novo em alguns minutos.");
    const alive = new Set<string>();
    for (const r of results) {
      const phone = r.exists ? jidToE164(r.jid) : null;
      if (phone) for (const v of phoneVariants(phone)) alive.add(v);
      else if (r.exists) throw new Error("O WhatsApp devolveu um contato sem telefone; verificação interrompida.");
    }
    return new Set(phonesE164.filter((p) => alive.has(p)));
  }

  async logout() {
    this.stopped = true;
    await this.sock?.logout().catch(() => undefined);
    this.sock = null;
  }

  async stop() {
    this.stopped = true;
    this.sock?.end(undefined);
    this.sock = null;
  }
}
