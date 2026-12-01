import { Router } from "express";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { prisma } from "../lib/prisma.js";
import { authOf, requireAuth, requireRole } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { NICHE_KEYS } from "../agents/niches.js";
import * as ai from "../team/command.service.js";
import * as places from "./google-places/places.service.js";

const keyBody = z.object({ apiKey: z.string().trim().min(20, "Chave muito curta").max(200).regex(/^[A-Za-z0-9_-]+$/, "Formato de chave inválido") });
const prospectBody = z.object({
  dailySearchLimit: z.number().int().min(10).max(10_000),
  monthlyRequestBudget: z.number().int().min(10).max(100_000),
  favoriteNiches: z.array(z.enum(NICHE_KEYS)).max(40),
  dailyMessageLimit: z.number().int().min(1).max(500).optional(),
  messageIntervalSec: z.number().int().min(15).max(3600).optional(),
  maxUnansweredMessages: z.number().int().min(1).max(10).optional(),
  sendHourStart: z.number().int().min(0).max(23).optional(),
  sendHourEnd: z.number().int().min(1).max(24).optional(),
  sendWeekends: z.boolean().optional(),
  followUpDays: z.number().int().min(0).max(30).optional(),
  outreachTemplate: z.string().trim().max(1200).nullable().optional().transform((v) => (v === "" ? null : v)),
  senderName: z.string().trim().max(80).nullable().optional(),
  serviceOffered: z.string().trim().max(300).nullable().optional(),
}).refine((b) => b.sendHourStart === undefined || b.sendHourEnd === undefined || b.sendHourStart < b.sendHourEnd, { message: "O horário final deve ser depois do inicial", path: ["sendHourEnd"] });

const outreachCfg = (s: { sendHourStart: number; sendHourEnd: number; sendWeekends: boolean; followUpDays: number; outreachTemplate: string | null }) => ({
  sendHourStart: s.sendHourStart, sendHourEnd: s.sendHourEnd, sendWeekends: s.sendWeekends, followUpDays: s.followUpDays, outreachTemplate: s.outreachTemplate,
});

export const integrationsRouter = Router();
integrationsRouter.use(requireAuth);

integrationsRouter.get("/google-places", async (req, res) => {
  res.json(await places.getPlacesStatus(authOf(req).organizationId));
});

/** A chave entra, é criptografada e nunca mais sai: o GET devolve só os 4 últimos caracteres. */
integrationsRouter.put("/google-places", requireRole("OWNER", "ADMIN"), validate(keyBody), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  await places.savePlacesKey(organizationId, req.body.apiKey);
  await audit({ action: "integration.google_places_saved", organizationId, userId, req });
  res.json(await places.getPlacesStatus(organizationId));
});

integrationsRouter.post("/google-places/test", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const { organizationId } = authOf(req);
  const result = await places.testPlacesKey(organizationId);
  res.json({ ...result, status: await places.getPlacesStatus(organizationId) });
});

integrationsRouter.delete("/google-places", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  await places.removePlacesKey(organizationId);
  await audit({ action: "integration.google_places_removed", organizationId, userId, req });
  res.status(204).end();
});

integrationsRouter.get("/ai", async (req, res) => {
  res.json(await ai.aiStatus(authOf(req).organizationId));
});

integrationsRouter.put("/ai", requireRole("OWNER", "ADMIN"), validate(keyBody), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const status = await ai.saveAiKey(organizationId, req.body.apiKey);
  await audit({ action: "integration.ai_saved", organizationId, userId, req });
  res.json(status);
});

integrationsRouter.delete("/ai", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  await ai.removeAiKey(organizationId);
  await audit({ action: "integration.ai_removed", organizationId, userId, req });
  res.status(204).end();
});

integrationsRouter.get("/prospecting", async (req, res) => {
  const organizationId = authOf(req).organizationId;
  const s = await prisma.organizationSettings.upsert({ where: { organizationId }, create: { organizationId }, update: {} });
  const profile = await prisma.aIConfiguration.findUnique({ where: { organizationId } });
  res.json({ dailySearchLimit: s.dailySearchLimit, monthlyRequestBudget: s.monthlyRequestBudget, favoriteNiches: s.favoriteNiches, dailyMessageLimit: s.dailyMessageLimit, messageIntervalSec: s.messageIntervalSec, maxUnansweredMessages: s.maxUnansweredMessages, ...outreachCfg(s), senderName: profile?.senderName ?? null, serviceOffered: profile?.serviceOffered ?? null });
});

integrationsRouter.put("/prospecting", requireRole("OWNER", "ADMIN"), validate(prospectBody), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const { senderName, serviceOffered, ...limits } = req.body as { senderName?: string | null; serviceOffered?: string | null } & Record<string, unknown>;
  const s = await prisma.organizationSettings.upsert({ where: { organizationId }, create: { organizationId, ...limits }, update: limits });
  // Perfil comercial: quem assina e o que oferece (usado pelo Writer e pelo "Gerar mensagem").
  const profile = await prisma.aIConfiguration.upsert({
    where: { organizationId },
    create: { organizationId, model: "templates", senderName: senderName ?? null, serviceOffered: serviceOffered ?? null },
    update: { ...(senderName !== undefined ? { senderName } : {}), ...(serviceOffered !== undefined ? { serviceOffered } : {}) },
  });
  await audit({ action: "settings.prospecting_updated", organizationId, userId, req });
  res.json({ dailySearchLimit: s.dailySearchLimit, monthlyRequestBudget: s.monthlyRequestBudget, favoriteNiches: s.favoriteNiches, dailyMessageLimit: s.dailyMessageLimit, messageIntervalSec: s.messageIntervalSec, maxUnansweredMessages: s.maxUnansweredMessages, ...outreachCfg(s), senderName: profile.senderName, serviceOffered: profile.serviceOffered });
});
