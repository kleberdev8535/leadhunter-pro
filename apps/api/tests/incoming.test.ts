import { describe, expect, it } from "vitest";
import { readIncoming } from "../src/whatsapp/baileys/incoming.js";

describe("leitura das mensagens recebidas no WhatsApp", () => {
  it("texto comum e texto com link/anúncio", () => {
    expect(readIncoming({ conversation: "Vim pelo anúncio" })?.body).toBe("Vim pelo anúncio");
    expect(readIncoming({ extendedTextMessage: { text: "Olá! Tenho interesse e queria mais informações, por favor." } })?.body).toBe("Olá! Tenho interesse e queria mais informações, por favor.");
  });

  it("abre mensagens temporárias, de visualização única e editadas", () => {
    expect(readIncoming({ ephemeralMessage: { message: { extendedTextMessage: { text: "Vim pelo anuncio" } } } })?.body).toBe("Vim pelo anuncio");
    expect(readIncoming({ viewOnceMessageV2: { message: { imageMessage: { caption: "olha" } } } })?.body).toBe("olha");
    expect(readIncoming({ ephemeralMessage: { message: { viewOnceMessage: { message: { conversation: "oi" } } } } })?.body).toBe("oi");
  });

  it("respostas de botão e mídia sem legenda", () => {
    expect(readIncoming({ buttonsResponseMessage: { selectedDisplayText: "Quero saber mais" } })?.body).toBe("Quero saber mais");
    expect(readIncoming({ audioMessage: { ptt: true } })?.body).toBe("[Mensagem de voz]");
    expect(readIncoming({ imageMessage: {} })?.body).toBe("[Imagem]");
  });

  it("ignora eventos técnicos (reação, apagar mensagem, troca de chaves)", () => {
    expect(readIncoming({ reactionMessage: { text: "👍" } })).toBeNull();
    expect(readIncoming({ protocolMessage: { type: 0 } })).toBeNull();
    expect(readIncoming({ senderKeyDistributionMessage: {} })).toBeNull();
    expect(readIncoming(null)).toBeNull();
  });
});
