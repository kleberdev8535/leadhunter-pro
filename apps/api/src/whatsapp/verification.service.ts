import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { activeProvider } from "./whatsapp.service.js";
import { startOfLocalDay } from "./messages.service.js";

/**
 * Confere no WhatsApp conectado quais telefones têm conta. Não envia mensagem.
 * Consultas demais também podem levar o número a ser restringido: por isso há lote, pausa,
 * teto diário e cache de 30 dias por telefone.
 */
export const DAILY_CHECK_LIMIT = 400;
const BATCH = 20;
const CACHE_MS = 30 * 86_400_000;
let pauseMs = 3000;
/** Só para testes. */
export const setVerifyPause = (ms: number) => {
  pauseMs = ms;
};

export async function checksLeftToday(organizationId: string) {
  const used = await prisma.whatsAppCheck.count({ where: { organizationId, checkedAt: { gte: startOfLocalDay() } } });
  return Math.max(0, DAILY_CHECK_LIMIT - used);
}

/** Devolve o que se sabe de cada telefone. Telefone ausente do mapa = não verificado (teto diário). */
export async function verifyPhones(organizationId: string, phones: string[]): Promise<Map<string, boolean>> {
  const unique = [...new Set(phones)];
  const cached = await prisma.whatsAppCheck.findMany({ where: { organizationId, phoneE164: { in: unique }, checkedAt: { gte: new Date(Date.now() - CACHE_MS) } } });
  const known = new Map(cached.map((c) => [c.phoneE164, c.exists]));
  const todo = unique.filter((p) => !known.has(p)).slice(0, await checksLeftToday(organizationId));
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const { provider } = await activeProvider(organizationId);
    const found = await provider.checkNumbers(batch);
    for (const phone of batch) {
      const exists = found.has(phone);
      known.set(phone, exists);
      await prisma.whatsAppCheck.upsert({
        where: { organizationId_phoneE164: { organizationId, phoneE164: phone } },
        create: { organizationId, phoneE164: phone, exists },
        update: { exists, checkedAt: new Date() },
      });
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  return known;
}

/** Verifica um lote de leads do CRM ainda não conferidos. */
export async function verifyLeads(organizationId: string) {
  const where = { organizationId, deletedAt: null, phoneE164: { not: null }, hasWhatsapp: null };
  const leads = await prisma.lead.findMany({ where, take: BATCH, orderBy: { createdAt: "desc" }, select: { id: true, phoneE164: true } });
  const known = await verifyPhones(organizationId, leads.map((l) => l.phoneE164!));
  let withWhatsapp = 0;
  let without = 0;
  for (const l of leads) {
    const exists = known.get(l.phoneE164!);
    if (exists === undefined) continue;
    if (exists) withWhatsapp++;
    else without++;
    await prisma.lead.update({ where: { id: l.id }, data: { hasWhatsapp: exists } });
  }
  if (leads.length > 0 && withWhatsapp + without === 0) {
    throw new AppError(429, "VERIFY_LIMIT", `Limite de ${DAILY_CHECK_LIMIT} verificações por dia atingido. Continue amanhã.`);
  }
  return { withWhatsapp, without, remaining: await prisma.lead.count({ where }) };
}
