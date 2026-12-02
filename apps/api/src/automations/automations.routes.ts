import { Router } from "express";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { AppError } from "../lib/errors.js";
import { authOf, requireAuth, requireRole } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { graphSchema } from "./graph.js";
import { settingsSchema } from "./settings.js";
import { cancelRun, retryRun } from "./engine.js";
import * as svc from "./automations.service.js";
import * as agents from "./agents.service.js";

const id = z.object({ id: z.string().uuid() });
const createBody = z.object({ name: z.string().trim().min(2, "Dê um nome à automação").max(120), description: z.string().trim().max(500).nullable().optional(), graph: graphSchema.optional() });
const saveBody = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  graph: graphSchema.optional(),
  settings: settingsSchema.partial().optional(),
});
const testBody = z.object({ leadId: z.string().uuid() });
const startBody = z.object({ leadIds: z.array(z.string().uuid()).min(1).max(50, "Inicie no máximo 50 leads por vez") });
const runsQuery = z.object({
  automationId: z.string().uuid().optional(),
  leadId: z.string().uuid().optional(),
  status: z.enum(["ACTIVE", "RUNNING", "WAITING", "COMPLETED", "FAILED", "CANCELLED"]).optional(),
  includeTests: z.coerce.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
const agentBody = z.object({
  role: z.enum(["ATTENDANCE", "SALES", "FOLLOW_UP", "OBJECTIONS", "QUALIFICATION", "INTENT"]),
  name: z.string().trim().min(2).max(80),
  instructions: z.string().trim().max(6000).default(""),
  knowledgeBase: z.string().trim().max(20_000).default(""),
  tone: z.string().trim().min(2).max(120).default("cordial e objetivo"),
  isActive: z.boolean().default(true),
});

export const automationsRouter = Router();
automationsRouter.use(requireAuth);

automationsRouter.get("/catalog", (_req, res) => res.json(svc.catalog()));
automationsRouter.get("/options", async (req, res) => res.json(await svc.editorOptions(authOf(req).organizationId)));

// ── Execuções ──
automationsRouter.get("/runs", validate(runsQuery, "query"), async (req, res) => {
  res.json(await svc.listRuns(authOf(req).organizationId, req.query as unknown as z.infer<typeof runsQuery>));
});
automationsRouter.get("/runs/overview", async (req, res) => res.json(await svc.runsOverview(authOf(req).organizationId)));
automationsRouter.get("/runs/:id", validate(id, "params"), async (req, res) => res.json(await svc.getRun(authOf(req).organizationId, req.params.id as string)));
automationsRouter.post("/runs/:id/cancel", validate(id, "params"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const ok = await cancelRun(organizationId, req.params.id as string, "um usuário");
  if (!ok) throw new AppError(409, "NOT_ACTIVE", "Esta execução já terminou.");
  await audit({ action: "automation.run_cancelled", organizationId, userId, entity: "AutomationRun", entityId: req.params.id as string, req });
  res.json(await svc.getRun(organizationId, req.params.id as string));
});
automationsRouter.post("/runs/:id/retry", requireRole("OWNER", "ADMIN"), validate(id, "params"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const r = await retryRun(organizationId, req.params.id as string);
  if (!r.ok) throw new AppError(409, "NOT_RETRYABLE", r.reason ?? "Não foi possível tentar de novo.");
  await audit({ action: "automation.run_retried", organizationId, userId, entity: "AutomationRun", entityId: req.params.id as string, req });
  res.json(await svc.getRun(organizationId, req.params.id as string));
});

// ── Agentes de IA ──
automationsRouter.get("/agents", async (req, res) => res.json(await agents.listAgents(authOf(req).organizationId)));
automationsRouter.post("/agents", requireRole("OWNER", "ADMIN"), validate(agentBody), async (req, res) => {
  res.status(201).json(await agents.createAgent(authOf(req).organizationId, req.body));
});
automationsRouter.patch("/agents/:id", requireRole("OWNER", "ADMIN"), validate(id, "params"), validate(agentBody.partial()), async (req, res) => {
  res.json(await agents.updateAgent(authOf(req).organizationId, req.params.id as string, req.body));
});
automationsRouter.delete("/agents/:id", requireRole("OWNER", "ADMIN"), validate(id, "params"), async (req, res) => {
  res.json(await agents.deleteAgent(authOf(req).organizationId, req.params.id as string));
});

// ── Automações ──
automationsRouter.get("/", async (req, res) => res.json(await svc.listAutomations(authOf(req).organizationId)));

automationsRouter.post("/", validate(createBody), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const a = await svc.createAutomation(organizationId, userId, req.body);
  await audit({ action: "automation.create", organizationId, userId, entity: "Automation", entityId: a.id, req });
  res.status(201).json(a);
});

automationsRouter.get("/:id", validate(id, "params"), async (req, res) => res.json(await svc.getAutomation(authOf(req).organizationId, req.params.id as string)));

automationsRouter.put("/:id", validate(id, "params"), validate(saveBody), async (req, res) => {
  res.json(await svc.saveAutomation(authOf(req).organizationId, req.params.id as string, req.body));
});

automationsRouter.get("/:id/validate", validate(id, "params"), async (req, res) => res.json({ issues: await svc.validateAutomation(authOf(req).organizationId, req.params.id as string) }));

automationsRouter.post("/:id/activate", requireRole("OWNER", "ADMIN"), validate(id, "params"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const r = await svc.activateAutomation(organizationId, userId, req.params.id as string);
  await audit({ action: "automation.activate", organizationId, userId, entity: "Automation", entityId: req.params.id as string, metadata: { version: r.automation.published?.version ?? null }, req });
  res.json(r);
});

automationsRouter.post("/:id/pause", requireRole("OWNER", "ADMIN"), validate(id, "params"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const a = await svc.pauseAutomation(organizationId, req.params.id as string);
  await audit({ action: "automation.pause", organizationId, userId, entity: "Automation", entityId: req.params.id as string, req });
  res.json(a);
});

automationsRouter.post("/:id/duplicate", validate(id, "params"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  res.status(201).json(await svc.duplicateAutomation(organizationId, userId, req.params.id as string));
});

automationsRouter.delete("/:id", requireRole("OWNER", "ADMIN"), validate(id, "params"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const cancelled = await svc.deleteAutomation(organizationId, req.params.id as string);
  await audit({ action: "automation.delete", organizationId, userId, entity: "Automation", entityId: req.params.id as string, metadata: { cancelledRuns: cancelled }, req });
  res.status(204).end();
});

automationsRouter.post("/:id/test", requireRole("OWNER", "ADMIN"), validate(id, "params"), validate(testBody), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const r = await svc.testAutomation(organizationId, userId, req.params.id as string, req.body.leadId);
  await audit({ action: "automation.test", organizationId, userId, entity: "Automation", entityId: req.params.id as string, metadata: { leadId: req.body.leadId, runId: r.runId }, req });
  res.status(201).json(r);
});

automationsRouter.post("/:id/start", requireRole("OWNER", "ADMIN"), validate(id, "params"), validate(startBody), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  const r = await svc.startManually(organizationId, userId, req.params.id as string, req.body.leadIds);
  await audit({ action: "automation.manual_start", organizationId, userId, entity: "Automation", entityId: req.params.id as string, metadata: { started: r.started, requested: req.body.leadIds.length }, req });
  res.json(r);
});
