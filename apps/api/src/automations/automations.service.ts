import type { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { AppError, badRequest, notFound } from "../lib/errors.js";
import { MODULES, VARIABLES, outputsFor } from "./catalog.js";
import { parseGraph, triggerOf, validateGraph, type FlowGraph } from "./graph.js";
import { parseSettings, type AutomationSettings } from "./settings.js";
import { cancelAutomationRuns, startRun } from "./engine.js";
import { ensureDefaultAgents } from "./agents.service.js";

const EMPTY: FlowGraph = { nodes: [], edges: [] };

async function get(organizationId: string, id: string) {
  const a = await prisma.automation.findFirst({ where: { id, organizationId, deletedAt: null } });
  if (!a) throw notFound("Automação não encontrada");
  return a;
}

/** Listagem com indicadores: leads vinculados, execuções, taxa de conclusão, última execução. */
export async function listAutomations(organizationId: string) {
  const automations = await prisma.automation.findMany({ where: { organizationId, deletedAt: null }, orderBy: { updatedAt: "desc" } });
  if (!automations.length) return [];
  const ids = automations.map((a) => a.id);
  const [byStatus, leads] = await Promise.all([
    prisma.automationRun.groupBy({ by: ["automationId", "status"], where: { automationId: { in: ids }, isTest: false }, _count: true }),
    prisma.automationRun.groupBy({ by: ["automationId", "leadId"], where: { automationId: { in: ids }, isTest: false } }),
  ]);
  return automations.map((a) => {
    const rows = byStatus.filter((r) => r.automationId === a.id);
    const count = (s?: string) => rows.filter((r) => !s || r.status === s).reduce((n, r) => n + r._count, 0);
    const finished = count("COMPLETED") + count("FAILED") + count("CANCELLED");
    const graph = parseGraph(a.draftGraph);
    return {
      id: a.id,
      name: a.name,
      description: a.description,
      status: a.status,
      published: !!a.publishedVersionId,
      triggerType: triggerOf(graph)?.type ?? null,
      modules: graph.nodes.length,
      leads: leads.filter((l) => l.automationId === a.id).length,
      runs: count(),
      active: count("RUNNING") + count("WAITING"),
      failed: count("FAILED"),
      completionRate: finished ? Math.round((count("COMPLETED") / finished) * 1000) / 10 : null,
      lastRunAt: a.lastRunAt,
      updatedAt: a.updatedAt,
    };
  });
}

export async function getAutomation(organizationId: string, id: string) {
  const a = await get(organizationId, id);
  const published = a.publishedVersionId ? await prisma.automationVersion.findUnique({ where: { id: a.publishedVersionId }, select: { id: true, version: true, graph: true, settings: true, createdAt: true } }) : null;
  const dirty = !published || JSON.stringify(published.graph) !== JSON.stringify(a.draftGraph) || JSON.stringify(published.settings) !== JSON.stringify(parseSettings(a.settings));
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    status: a.status,
    graph: parseGraph(a.draftGraph),
    settings: parseSettings(a.settings),
    published: published ? { id: published.id, version: published.version, createdAt: published.createdAt } : null,
    hasUnpublishedChanges: dirty,
    updatedAt: a.updatedAt,
  };
}

export async function createAutomation(organizationId: string, userId: string, input: { name: string; description?: string | null; graph?: FlowGraph }) {
  const a = await prisma.automation.create({
    data: { organizationId, createdById: userId, name: input.name, description: input.description ?? null, draftGraph: (input.graph ?? EMPTY) as Prisma.InputJsonObject, settings: parseSettings({}) },
  });
  return getAutomation(organizationId, a.id);
}

/** Salvar = gravar o rascunho. Execuções em andamento continuam na versão publicada. */
export async function saveAutomation(organizationId: string, id: string, input: { name?: string; description?: string | null; graph?: FlowGraph; settings?: Partial<AutomationSettings> }) {
  const a = await get(organizationId, id);
  await prisma.automation.update({
    where: { id },
    data: {
      name: input.name,
      description: input.description,
      draftGraph: input.graph ? (input.graph as Prisma.InputJsonObject) : undefined,
      settings: input.settings ? parseSettings({ ...parseSettings(a.settings), ...input.settings }) : undefined,
    },
  });
  return getAutomation(organizationId, id);
}

export async function validateAutomation(organizationId: string, id: string) {
  const a = await get(organizationId, id);
  return validateGraph(organizationId, parseGraph(a.draftGraph), a.id);
}

async function createVersion(organizationId: string, userId: string, automationId: string, graph: FlowGraph, settings: AutomationSettings, isTest: boolean) {
  const trigger = triggerOf(graph)!;
  const last = await prisma.automationVersion.findFirst({ where: { automationId }, orderBy: { version: "desc" }, select: { version: true } });
  return prisma.automationVersion.create({
    data: {
      organizationId,
      automationId,
      version: (last?.version ?? 0) + 1,
      graph: graph as Prisma.InputJsonObject,
      settings,
      triggerType: trigger.type,
      triggerConfig: (trigger.data.config ?? {}) as Prisma.InputJsonObject,
      isTest,
      createdById: userId,
    },
  });
}

/** Publicar e ativar: valida, congela uma nova versão e passa a receber gatilhos. */
export async function activateAutomation(organizationId: string, userId: string, id: string) {
  const a = await get(organizationId, id);
  const graph = parseGraph(a.draftGraph);
  const issues = await validateGraph(organizationId, graph, a.id);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) throw new AppError(422, "INVALID_FLOW", "Corrija os problemas do fluxo antes de ativar.", errors);
  const settings = parseSettings(a.settings);
  const current = a.publishedVersionId ? await prisma.automationVersion.findUnique({ where: { id: a.publishedVersionId } }) : null;
  const unchanged = current && JSON.stringify(current.graph) === JSON.stringify(graph) && JSON.stringify(current.settings) === JSON.stringify(settings);
  const version = unchanged ? current : await createVersion(organizationId, userId, a.id, graph, settings, false);
  await prisma.automation.update({ where: { id }, data: { status: "ACTIVE", publishedVersionId: version.id } });
  return { automation: await getAutomation(organizationId, id), warnings: issues.filter((i) => i.severity === "warning") };
}

/** Pausar: para de receber gatilhos e congela as execuções (nenhuma mensagem sai até reativar). */
export async function pauseAutomation(organizationId: string, id: string) {
  await get(organizationId, id);
  await prisma.automation.update({ where: { id }, data: { status: "PAUSED" } });
  return getAutomation(organizationId, id);
}

export async function duplicateAutomation(organizationId: string, userId: string, id: string) {
  const a = await get(organizationId, id);
  const copy = await prisma.automation.create({
    data: { organizationId, createdById: userId, name: `${a.name} (cópia)`.slice(0, 120), description: a.description, draftGraph: a.draftGraph as Prisma.InputJsonObject, settings: a.settings as Prisma.InputJsonObject },
  });
  return getAutomation(organizationId, copy.id);
}

export async function deleteAutomation(organizationId: string, id: string) {
  await get(organizationId, id);
  await prisma.automation.update({ where: { id }, data: { deletedAt: new Date(), status: "PAUSED" } });
  return cancelAutomationRuns(organizationId, id, "Automação excluída");
}

/** Testar fluxo: roda o rascunho atual para um lead escolhido (número autorizado), com mensagens reais. */
export async function testAutomation(organizationId: string, userId: string, id: string, leadId: string) {
  const a = await get(organizationId, id);
  const graph = parseGraph(a.draftGraph);
  const issues = await validateGraph(organizationId, graph, a.id);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) throw new AppError(422, "INVALID_FLOW", "Corrija os problemas do fluxo antes de testar.", errors);
  const lead = await prisma.lead.findFirst({ where: { id: leadId, organizationId, deletedAt: null }, select: { id: true } });
  if (!lead) throw notFound("Lead não encontrado");
  const version = await createVersion(organizationId, userId, a.id, graph, parseSettings(a.settings), true);
  const r = await startRun({ organizationId, automationId: a.id, versionId: version.id, leadId, triggerType: "test", triggerData: { test: true }, isTest: true, startedById: userId });
  if (!r.started) throw new AppError(409, "NOT_STARTED", r.reason);
  return { runId: r.runId, versionId: version.id };
}

/** Início manual: só para automações com gatilho "Início manual", ativas, até 50 leads por vez. */
export async function startManually(organizationId: string, userId: string, id: string, leadIds: string[]) {
  const a = await get(organizationId, id);
  if (a.status !== "ACTIVE" || !a.publishedVersionId) throw new AppError(409, "NOT_ACTIVE", "Ative a automação antes de iniciar.");
  const version = await prisma.automationVersion.findUniqueOrThrow({ where: { id: a.publishedVersionId } });
  if (version.triggerType !== "trigger.manual") throw badRequest("Esta automação não tem o gatilho \"Início manual\".");
  const results: { leadId: string; started: boolean; reason?: string }[] = [];
  const stamp = Date.now();
  for (const leadId of leadIds) {
    const r = await startRun({ organizationId, automationId: a.id, versionId: version.id, leadId, triggerType: "trigger.manual", triggerData: { startedBy: userId }, idempotencyKey: `manual:${a.id}:${leadId}:${stamp}`, startedById: userId });
    results.push(r.started ? { leadId, started: true } : { leadId, started: false, reason: r.reason });
  }
  return { started: results.filter((r) => r.started).length, skipped: results.filter((r) => !r.started), results };
}

/** Dados para os seletores do editor (tudo filtrado pela organização). */
export async function editorOptions(organizationId: string) {
  await ensureDefaultAgents(organizationId);
  const pipeline = await prisma.pipeline.findFirst({ where: { organizationId, isDefault: true }, include: { stages: { orderBy: { position: "asc" } } } });
  const [tags, members, fields, agents, automations, media, ai, wa] = await Promise.all([
    prisma.tag.findMany({ where: { organizationId }, orderBy: { name: "asc" }, select: { id: true, name: true, color: true } }),
    prisma.membership.findMany({ where: { organizationId }, select: { user: { select: { id: true, name: true } } } }),
    prisma.customFieldDefinition.findMany({ where: { organizationId }, orderBy: { createdAt: "asc" }, select: { key: true, label: true, type: true, options: true } }),
    prisma.conversationAgent.findMany({ where: { organizationId }, orderBy: [{ role: "asc" }, { name: "asc" }], select: { id: true, name: true, role: true, isActive: true } }),
    prisma.automation.findMany({ where: { organizationId, deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, status: true, publishedVersionId: true } }),
    prisma.mediaAsset.findMany({ where: { organizationId, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 500, select: { id: true, name: true, kind: true, mimeType: true, sizeBytes: true } }),
    prisma.integration.findUnique({ where: { organizationId_provider: { organizationId, provider: "AI_ANTHROPIC" } }, select: { status: true, encryptedCredentials: true } }),
    prisma.whatsAppConnection.findFirst({ where: { organizationId, provider: "WHATSAPP_QR" }, select: { status: true } }),
  ]);
  return {
    stages: pipeline?.stages.map((s) => ({ id: s.id, name: s.name, color: s.color, kind: s.kind })) ?? [],
    tags,
    members: members.map((m) => m.user),
    customFields: fields,
    agents,
    automations: automations.map((a) => ({ id: a.id, name: a.name, status: a.status, published: !!a.publishedVersionId })),
    media,
    variables: [...VARIABLES, ...fields.map((f) => ({ key: `campo.${f.key}`, label: f.label }))],
    aiConfigured: !!ai?.encryptedCredentials && ai.status !== "INVALID",
    whatsappConnected: wa?.status === "CONNECTED",
  };
}

export const catalog = () => ({ modules: MODULES });
export { outputsFor };

// ───────────── Execuções ─────────────

const runInclude = {
  lead: { select: { id: true, companyName: true, contactName: true, phone: true } },
  automation: { select: { id: true, name: true } },
} satisfies Prisma.AutomationRunInclude;

const serializeRun = (r: Prisma.AutomationRunGetPayload<{ include: typeof runInclude }>) => ({
  id: r.id,
  automation: r.automation,
  lead: r.lead,
  status: r.status,
  isTest: r.isTest,
  currentNodeId: r.currentNodeId,
  waitingFor: r.waitingFor,
  waitUntil: r.waitUntil,
  triggerType: r.triggerType,
  outcome: r.outcome,
  error: r.error,
  startedAt: r.startedAt,
  completedAt: r.completedAt,
  updatedAt: r.updatedAt,
});

export async function listRuns(organizationId: string, q: { automationId?: string; leadId?: string; status?: string; includeTests?: boolean; limit: number }) {
  const runs = await prisma.automationRun.findMany({
    where: {
      organizationId,
      automationId: q.automationId,
      leadId: q.leadId,
      ...(q.status === "ACTIVE" ? { status: { in: ["RUNNING", "WAITING"] } } : q.status ? { status: q.status as never } : {}),
      ...(q.includeTests ? {} : { isTest: false }),
    },
    orderBy: { startedAt: "desc" },
    take: q.limit,
    include: runInclude,
  });
  return runs.map(serializeRun);
}

/** Linha do tempo completa: passos executados + mensagens geradas (com o status real de envio). */
export async function getRun(organizationId: string, id: string) {
  const run = await prisma.automationRun.findFirst({ where: { id, organizationId }, include: { ...runInclude, steps: { orderBy: { startedAt: "asc" } }, version: { select: { version: true, isTest: true, graph: true } } } });
  if (!run) throw notFound("Execução não encontrada");
  const [messages, jobs] = await Promise.all([
    prisma.whatsAppMessage.findMany({ where: { automationRunId: id }, orderBy: { createdAt: "asc" }, select: { id: true, body: true, status: true, mediaKind: true, error: true, sendAfter: true, sentAt: true, createdAt: true } }),
    prisma.automationJob.findMany({ where: { runId: id, status: "PENDING" }, orderBy: { runAt: "asc" }, select: { kind: true, nodeId: true, runAt: true } }),
  ]);
  return {
    ...serializeRun(run),
    version: { number: run.version.version, isTest: run.version.isTest },
    graph: parseGraph(run.version.graph),
    context: run.context,
    steps: run.steps.map((s) => ({ id: s.id, nodeId: s.nodeId, nodeType: s.nodeType, label: s.label, status: s.status, output: s.output, error: s.error, attempt: s.attempt, startedAt: s.startedAt, finishedAt: s.finishedAt, durationMs: s.durationMs })),
    messages,
    scheduled: jobs,
  };
}

/** Painel de execuções: o que os agentes estão fazendo agora e o resultado acumulado. */
export async function runsOverview(organizationId: string, days = 30) {
  const since = new Date(Date.now() - days * 86_400_000);
  const [byStatus, inAutomation, followUps, sent, replies, converted] = await Promise.all([
    prisma.automationRun.groupBy({ by: ["status"], where: { organizationId, isTest: false, startedAt: { gte: since } }, _count: true }),
    prisma.automationRun.findMany({ where: { organizationId, isTest: false, status: { in: ["RUNNING", "WAITING"] } }, distinct: ["leadId"], select: { leadId: true } }),
    prisma.automationRun.count({ where: { organizationId, isTest: false, status: "WAITING", waitingFor: "TIMER" } }),
    prisma.whatsAppMessage.count({ where: { organizationId, automationRunId: { not: null }, status: { in: ["SENT", "DELIVERED", "READ"] }, createdAt: { gte: since } } }),
    prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*)::bigint AS n FROM "WhatsAppMessage" m
        JOIN "WhatsAppConversation" c ON c.id = m."conversationId"
       WHERE m."organizationId" = ${organizationId}::uuid AND m.direction = 'INBOUND' AND m."createdAt" >= ${since}
         AND EXISTS (SELECT 1 FROM "AutomationRun" r WHERE r."leadId" = c."leadId" AND r."isTest" = false AND r."startedAt" <= m."createdAt" AND (r."completedAt" IS NULL OR r."completedAt" >= m."createdAt"))`,
    prisma.automationRun.findMany({
      where: { organizationId, isTest: false, startedAt: { gte: since }, lead: { convertedAt: { not: null } } },
      distinct: ["leadId"],
      select: { leadId: true, startedAt: true, lead: { select: { convertedAt: true } } },
    }),
  ]);
  const count = (s: string) => byStatus.find((b) => b.status === s)?._count ?? 0;
  return {
    days,
    leadsInAutomation: inAutomation.length,
    running: count("RUNNING") + count("WAITING"),
    completed: count("COMPLETED"),
    failed: count("FAILED"),
    cancelled: count("CANCELLED"),
    followUpsScheduled: followUps,
    messagesSent: sent,
    repliesReceived: Number(replies[0]?.n ?? 0),
    converted: converted.filter((c) => c.lead.convertedAt! >= c.startedAt).length,
  };
}
