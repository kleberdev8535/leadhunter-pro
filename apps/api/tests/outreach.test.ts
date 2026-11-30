import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, registerAndLogin, resetDb } from "./helpers.js";
import { prisma } from "../src/lib/prisma.js";
import { activeProvider, setProviderFactory, stopAll } from "../src/whatsapp/whatsapp.service.js";
import { dispatchDue, handleInbound } from "../src/whatsapp/messages.service.js";
import { insideWindow, runOutreach, scheduleInitial, setOutreachPaused } from "../src/whatsapp/outreach.service.js";
import type { ProviderEvents } from "../src/whatsapp/provider.js";

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));
let events: ProviderEvents;
let sent: string[] = [];
let failure: string | null = null;
setProviderFactory((_id, e) => {
  events = e;
  return {
    start: async () => e.onQr("QR"),
    sendText: async (to: string) => {
      if (failure) throw new Error(failure);
      sent.push(to);
      return randomUUID();
    },
    checkNumbers: async (phones: string[]) => new Set(phones),
    logout: async () => {},
    stop: async () => {},
  };
});

beforeEach(async () => {
  await resetDb();
  sent = [];
  failure = null;
});
afterEach(() => stopAll());
afterAll(() => prisma.$disconnect());

async function setup(n = 1) {
  const user = await registerAndLogin();
  const { organizationId, token } = user;
  await api().post("/api/whatsapp/connect").set(auth(token)).expect(200);
  await wait();
  events.onOpen({ phoneE164: "+5511900000000" });
  for (let i = 0; i < 100 && !(await prisma.whatsAppConnection.findFirst({ where: { status: "CONNECTED" } })); i++) await wait(50);
  await wait();
  await prisma.organizationSettings.upsert({
    where: { organizationId },
    create: { organizationId, sendHourStart: 0, sendHourEnd: 24, sendWeekends: true },
    update: { sendHourStart: 0, sendHourEnd: 24, sendWeekends: true },
  });
  await prisma.aIConfiguration.create({ data: { organizationId, model: "templates", senderName: "Lucas", serviceOffered: "plaquinhas NFC" } });
  const leads: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await api().post("/api/crm/leads").set(auth(token)).send({ companyName: `Cantina ${i}`, phone: `(11) 98888-000${i}` }).expect(201);
    leads.push(r.body.id);
    expect(await scheduleInitial(organizationId, { leadId: r.body.id, body: `Olá Cantina ${i}`, createdById: user.userId })).toBe(true);
  }
  return { ...user, leads };
}
const tick = async (at = new Date()) => {
  await runOutreach(at);
  await dispatchDue(activeProvider);
  await runOutreach(at);
};
const later = (ms: number) => new Date(Date.now() + ms);

describe("envio automático", () => {
  it("envia uma por vez respeitando o intervalo e move o card", async () => {
    const { organizationId, leads } = await setup(2);
    await tick();
    expect(sent).toEqual(["+5511988880000"]);
    await tick(); // ainda dentro do intervalo
    expect(sent).toHaveLength(1);
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leads[0]! }, include: { stage: true } });
    expect(lead.stage.key).toBe("awaiting_reply");
    // Simula que o intervalo passou.
    await prisma.whatsAppMessage.updateMany({ where: { organizationId }, data: { sentAt: later(-3_600_000), sendAfter: later(-3_600_000) } });
    await tick();
    expect(sent).toHaveLength(2);
  });

  it("pausado, fora do horário ou no limite diário não sai nada", async () => {
    const { organizationId } = await setup(1);
    await setOutreachPaused(organizationId, true);
    await tick();
    expect(sent).toHaveLength(0);
    await setOutreachPaused(organizationId, false);
    expect(insideWindow({ sendHourStart: 9, sendHourEnd: 18, sendWeekends: false }, new Date("2026-11-30T15:00:00Z"))).toBe(true); // seg 12h
    expect(insideWindow({ sendHourStart: 9, sendHourEnd: 18, sendWeekends: false }, new Date("2026-11-30T22:00:00Z"))).toBe(false); // seg 19h
    expect(insideWindow({ sendHourStart: 9, sendHourEnd: 18, sendWeekends: false }, new Date("2026-11-29T15:00:00Z"))).toBe(false); // domingo
    await prisma.organizationSettings.update({ where: { organizationId }, data: { dailyMessageLimit: 0 } });
    await tick();
    expect(sent).toHaveLength(0);
  });

  it("pausar devolve à lista o que estava na fila e retomar envia uma única vez", async () => {
    const { organizationId } = await setup(1);
    await runOutreach();
    expect(await prisma.whatsAppMessage.count({ where: { status: "QUEUED" } })).toBe(1);
    await setOutreachPaused(organizationId, true);
    await dispatchDue(activeProvider);
    expect(sent).toHaveLength(0);
    await setOutreachPaused(organizationId, false);
    await tick(later(1000));
    expect(sent).toHaveLength(1);
  });

  it("não escreve duas vezes para o mesmo telefone nem para quem já avançou", async () => {
    const { organizationId, token, leads } = await setup(1);
    expect(await scheduleInitial(organizationId, { leadId: leads[0]!, body: "x", createdById: null })).toBe(false);
    const other = await api().post("/api/crm/leads").set(auth(token)).send({ companyName: "Outra", phone: "(11) 97777-0000" });
    const negotiation = await prisma.pipelineStage.findFirstOrThrow({ where: { organizationId, key: "negotiation" } });
    await prisma.lead.update({ where: { id: other.body.id }, data: { stageId: negotiation.id } });
    expect(await scheduleInitial(organizationId, { leadId: other.body.id, body: "x", createdById: null })).toBe(false);
  });

  it("faz um follow-up só se não houve resposta, e quem responde gera aviso", async () => {
    const { organizationId, leads, userId } = await setup(1);
    await tick();
    const fu = await prisma.outreachItem.findFirstOrThrow({ where: { leadId: leads[0]!, kind: "FOLLOW_UP" } });
    expect(fu.notBefore.getTime()).toBeGreaterThan(Date.now() + 2 * 86_400_000);
    const conn = await prisma.whatsAppConnection.findFirstOrThrow({ where: { organizationId } });
    await handleInbound(organizationId, conn.id, { externalId: "in-1", fromE164: "+5511988880000", chatId: "x", body: "Quero ver", timestamp: new Date() });
    expect(await prisma.notification.count({ where: { userId, title: { contains: "respondeu" } } })).toBe(1);
    await tick(later(4 * 86_400_000));
    expect(sent).toHaveLength(1);
    expect((await prisma.outreachItem.findUniqueOrThrow({ where: { id: fu.id } })).status).toBe("SKIPPED");
  });

  it("sem resposta, o follow-up sai uma vez", async () => {
    const { leads } = await setup(1);
    await tick();
    await prisma.whatsAppMessage.updateMany({ data: { sentAt: later(-3_600_000), sendAfter: later(-3_600_000) } });
    await tick(later(4 * 86_400_000));
    await tick(later(9 * 86_400_000));
    expect(sent).toHaveLength(2);
    expect(await prisma.outreachItem.count({ where: { leadId: leads[0]!, status: "SENT" } })).toBe(2);
  });

  it("número sem WhatsApp é marcado como falha e não é tentado de novo", async () => {
    const { leads } = await setup(1);
    failure = "Este número não tem WhatsApp";
    await tick();
    await tick(later(3_600_000));
    expect(await prisma.outreachItem.findFirstOrThrow({ where: { leadId: leads[0]! } })).toMatchObject({ status: "FAILED", reason: failure });
  });

  it("Nova conversa lista só quem ainda não foi chamado", async () => {
    const { token } = await setup(2);
    const list = async () => (await api().get("/api/crm/leads?contacted=no").set(auth(token)).expect(200)).body as { companyName: string; scheduled: boolean }[];
    expect((await list()).map((l) => [l.companyName, l.scheduled]).sort()).toEqual([["Cantina 0", true], ["Cantina 1", true]]);
    await tick();
    expect((await list()).map((l) => l.companyName)).toEqual(["Cantina 1"]);
    failure = "Este número não tem WhatsApp";
    await prisma.whatsAppMessage.updateMany({ data: { sentAt: later(-3_600_000), sendAfter: later(-3_600_000) } });
    await tick();
    expect(await list()).toEqual([]);
  });

  it("a missão exige a confirmação da base legal", async () => {
    const { token } = await setup(0);
    const body = { search: { niches: ["restaurantes"], city: "Osasco", state: "SP", quantity: 10 }, autoSend: true, idempotencyKey: randomUUID() };
    await api().post("/api/office/team-runs").set(auth(token)).send(body).expect(400);
  });
});
