import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, registerAndLogin, resetDb } from "./helpers.js";
import { prisma } from "../src/lib/prisma.js";
import { setProviderFactory, stopAll } from "../src/whatsapp/whatsapp.service.js";
import { setVerifyPause, verifyPhones } from "../src/whatsapp/verification.service.js";
import { handleInbound } from "../src/whatsapp/messages.service.js";
import { phoneVariants, type ProviderEvents } from "../src/whatsapp/provider.js";
import { TaskRunner } from "../src/tasks/services/task-runner.js";
import { PostgresTaskQueue } from "../src/tasks/queues/task-queue.js";
import { HANDLERS } from "../src/agents/workers/index.js";

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));
let events: ProviderEvents;
let asked: string[] = [];
const hasAccount = (p: string) => Number(p.at(-1)) % 2 === 0;
setVerifyPause(0);
setProviderFactory((_id, e) => {
  events = e;
  return {
    start: async () => e.onQr("QR"),
    sendText: async () => randomUUID(),
    checkNumbers: async (phones: string[]) => {
      asked.push(...phones);
      return new Set(phones.filter(hasAccount));
    },
    logout: async () => {},
    stop: async () => {},
  };
});
beforeEach(async () => {
  await resetDb();
  asked = [];
});
afterEach(() => stopAll());
afterAll(() => prisma.$disconnect());

async function connected() {
  const u = await registerAndLogin();
  await api().post("/api/whatsapp/connect").set(auth(u.token)).expect(200);
  await wait();
  events.onOpen({ phoneE164: "+5511900000000" });
  for (let i = 0; i < 100 && !(await prisma.whatsAppConnection.findFirst({ where: { status: "CONNECTED" } })); i++) await wait(50);
  await wait();
  return u;
}
const place = (i: number) => ({ id: `p-${i}`, displayName: { text: `Cantina ${i}` }, nationalPhoneNumber: `(11) 3333-000${i}`, businessStatus: "OPERATIONAL" });
const hunt = async (token: string, quantity: number, pages: unknown[][]) => {
  await api().put("/api/integrations/google-places").set(auth(token)).send({ apiKey: "AIzaFAKE_key_for_tests_123456" }).expect(200);
  const fetch = (async (_u: string, init?: RequestInit) => {
    const i = Number((JSON.parse(String(init?.body ?? "{}")) as { pageToken?: string }).pageToken ?? 0);
    return new Response(JSON.stringify({ places: pages[i], nextPageToken: i + 1 < pages.length ? String(i + 1) : undefined }));
  }) as unknown as typeof globalThis.fetch;
  const r = await api().post("/api/office/tasks").set(auth(token))
    .send({ taskType: "SEARCH_LEADS", idempotencyKey: randomUUID(), parameters: { niches: ["restaurantes"], city: "Osasco", state: "SP", quantity, requireWhatsapp: true } }).expect(201);
  await new TaskRunner({ handlers: HANDLERS, queue: new PostgresTaskQueue(), deps: { fetch } }).runOnce();
  return prisma.agentTask.findUniqueOrThrow({ where: { id: r.body.id } });
};

describe("verificação de WhatsApp", () => {
  it("Hunter descarta quem não tem e busca mais páginas até completar a quantidade", async () => {
    const { token } = await connected();
    const t = await hunt(token, 3, [[place(1), place(2), place(3)], [place(4), place(5), place(6)]]);
    expect(t.result).toMatchObject({ saved: 3, withoutWhatsapp: 3 });
    const names = (await prisma.searchResult.findMany()).map((r) => r.name).sort();
    expect(names).toEqual(["Cantina 2", "Cantina 4", "Cantina 6"]);
  });

  it("sem WhatsApp conectado, explica o que fazer", async () => {
    const { token } = await registerAndLogin();
    const t = await hunt(token, 3, [[place(2)]]);
    expect(t.status).toBe("FAILED");
    expect(t.errorMessage).toMatch(/Conecte o WhatsApp/);
  });

  it("não consulta de novo um número já conferido", async () => {
    const { organizationId } = await connected();
    await verifyPhones(organizationId, ["+551133330002", "+551133330003"]);
    const again = await verifyPhones(organizationId, ["+551133330002", "+551133330003"]);
    expect(asked).toHaveLength(2);
    expect([...again.values()]).toEqual([true, false]);
  });

  it("verifica os leads do CRM e filtra", async () => {
    const { token } = await connected();
    for (const i of [1, 2]) await api().post("/api/crm/leads").set(auth(token)).send({ companyName: `Cantina ${i}`, phone: `(11) 3333-000${i}` }).expect(201);
    const r = await api().post("/api/whatsapp/verify-leads").set(auth(token)).expect(200);
    expect(r.body).toEqual({ withWhatsapp: 1, without: 1, remaining: 0 });
    const yes = await api().get("/api/crm/leads?whatsapp=yes").set(auth(token)).expect(200);
    expect(yes.body.map((l: { companyName: string }) => l.companyName)).toEqual(["Cantina 2"]);
  });

  it("reconhece resposta e SAIR quando o WhatsApp informa o celular sem o nono dígito", async () => {
    const { token, organizationId } = await connected();
    await api().post("/api/crm/leads").set(auth(token)).send({ companyName: "Mineira", phone: "(31) 98888-7777" }).expect(201);
    const conn = await prisma.whatsAppConnection.findFirstOrThrow({ where: { organizationId } });
    await handleInbound(organizationId, conn.id, { externalId: "x1", fromE164: "+553188887777", chatId: "x", body: "SAIR", timestamp: new Date() });
    expect(await prisma.suppressionList.findFirst({ where: { organizationId } })).toMatchObject({ phoneE164: "+5531988887777" });
    expect(phoneVariants("+551133330002")).toEqual(["+551133330002"]);
  });
});
