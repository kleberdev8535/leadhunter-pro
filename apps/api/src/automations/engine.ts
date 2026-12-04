import { randomUUID } from "node:crypto";
import type { AutomationJob, AutomationRun, Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { officeEvents } from "../office/events/office-events.js";
import { MODULE_MAP } from "./catalog.js";
import { nodeLabel, nextNode, parseGraph, triggerOf, type FlowNode } from "./graph.js";
import { parseSettings } from "./settings.js";
import { NODE_HANDLERS } from "./nodes.js";
import { DeferError, PermanentError, RetryableError } from "./errors.js";
import { pendingInbound, type ExecContext, type NodeResult, type RunContext } from "./runtime.js";

/**
 * Motor de execução das automações. Tudo que precisa acontecer depois (próximo módulo, fim de uma
 * espera, resposta do contato) vira uma linha em AutomationJob com horário — nada fica só na memória,
 * então esperas de horas ou dias sobrevivem a reinícios e deploys.
 */

const WORKER_ID = `auto-${randomUUID().slice(0, 8)}`;
const MAX_STEPS = 300;
const MAX_ATTEMPTS = 6;
const BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000];
/** Respostas em sequência ("oi" + "tudo bem?" + "quanto custa?") são tratadas juntas. */
const REPLY_DEBOUNCE_MS = Number(process.env.AUTOMATION_REPLY_DEBOUNCE_MS ?? 8000);
const ACTIVE = ["RUNNING", "WAITING"] as const;

const publish = (run: Pick<AutomationRun, "id" | "organizationId" | "automationId" | "status" | "currentNodeId" | "leadId">) =>
  officeEvents.publish(run.organizationId, "automation:run_updated", { runId: run.id, automationId: run.automationId, leadId: run.leadId, status: run.status, currentNodeId: run.currentNodeId });

function withDefaults(node: FlowNode): Record<string, unknown> {
  const def = MODULE_MAP.get(node.type);
  const cfg: Record<string, unknown> = {};
  for (const f of def?.fields ?? []) if (f.default !== undefined) cfg[f.key] = f.default;
  return { ...cfg, ...node.data.config };
}

// ───────────── Início ─────────────

export interface StartInput {
  organizationId: string;
  automationId: string;
  versionId: string;
  leadId: string;
  triggerType: string;
  triggerData?: Prisma.InputJsonObject;
  idempotencyKey?: string;
  isTest?: boolean;
  startedById?: string | null;
  /** Mensagem que disparou a automação: fica "pendente" para o primeiro módulo que tratar respostas. */
  triggerMessageAt?: Date;
}

export type StartResult = { started: true; runId: string } | { started: false; reason: string };

export async function startRun(input: StartInput): Promise<StartResult> {
  const version = await prisma.automationVersion.findFirst({ where: { id: input.versionId, organizationId: input.organizationId } });
  if (!version) return { started: false, reason: "Versão não encontrada" };
  const graph = parseGraph(version.graph);
  const settings = parseSettings(version.settings);
  const trigger = triggerOf(graph);
  if (!trigger) return { started: false, reason: "Fluxo sem gatilho" };
  const lead = await prisma.lead.findFirst({ where: { id: input.leadId, organizationId: input.organizationId, deletedAt: null }, select: { id: true } });
  if (!lead) return { started: false, reason: "Lead não encontrado" };

  if (input.idempotencyKey && (await prisma.automationRun.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true } }))) {
    return { started: false, reason: "Este evento já iniciou esta automação" };
  }
  if (!settings.allowReentry && !input.isTest) {
    // Execução cancelada à mão não conta: cancelar não deve bloquear o contato para sempre.
    const before = await prisma.automationRun.findFirst({ where: { automationId: input.automationId, leadId: input.leadId, isTest: false, NOT: { status: "CANCELLED", outcome: "cancelled" } }, select: { id: true } });
    if (before) return { started: false, reason: "O lead já passou por esta automação" };
  }

  const at = input.triggerMessageAt?.toISOString();
  const context: RunContext = { steps: 0, ...(at ? { handledInboundAt: at, triggerInboundAt: at } : {}) };
  const first = nextNode(graph, trigger.id, "out");

  let replaced: string | null = null;
  let run: AutomationRun;
  try {
    run = await prisma.$transaction(async (tx) => {
      // Serializa inícios concorrentes para o mesmo contato.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.leadId}))`;
      const lock = await tx.automationLock.findUnique({ where: { leadId: input.leadId } });
      if (lock) {
        const holder = await tx.automationRun.findUnique({ where: { id: lock.runId }, select: { id: true, status: true, automationId: true } });
        const busy = holder && (ACTIVE as readonly string[]).includes(holder.status);
        if (busy) {
          if (settings.whenLeadBusy !== "replace" || input.isTest) throw new SkipStart(input.isTest ? "O lead está em outra automação agora. Cancele aquela execução para testar." : "O lead já está em outra automação");
          await tx.automationRun.update({ where: { id: holder.id }, data: { status: "CANCELLED", outcome: "replaced", waitingFor: null, completedAt: new Date(), error: "Substituída por outra automação" } });
          await tx.automationJob.updateMany({ where: { runId: holder.id, status: "PENDING" }, data: { status: "CANCELLED" } });
          replaced = holder.id;
        }
      }
      const created = await tx.automationRun.create({
        data: {
          organizationId: input.organizationId,
          automationId: input.automationId,
          versionId: version.id,
          leadId: input.leadId,
          triggerType: input.triggerType,
          triggerData: input.triggerData ?? {},
          idempotencyKey: input.idempotencyKey ?? null,
          isTest: !!input.isTest,
          startedById: input.startedById ?? null,
          context: context as Prisma.InputJsonObject,
          currentNodeId: first?.id ?? null,
          status: first ? "RUNNING" : "COMPLETED",
          completedAt: first ? null : new Date(),
          outcome: first ? null : "completed",
        },
      });
      if (first) {
        await tx.automationLock.upsert({
          where: { leadId: input.leadId },
          create: { leadId: input.leadId, organizationId: input.organizationId, runId: created.id, expiresAt: new Date(Date.now() + 365 * 86_400_000) },
          update: { runId: created.id, expiresAt: new Date(Date.now() + 365 * 86_400_000) },
        });
        await tx.automationJob.create({ data: { organizationId: input.organizationId, runId: created.id, nodeId: first.id, kind: "EXECUTE", runAt: new Date() } });
      }
      await tx.automationStep.create({
        data: {
          organizationId: input.organizationId,
          runId: created.id,
          nodeId: trigger.id,
          nodeType: trigger.type,
          label: `${input.isTest ? "Teste iniciado" : "Lead entrou no fluxo"}: ${nodeLabel(trigger)}`.slice(0, 200),
          status: "COMPLETED",
          input: input.triggerData ?? {},
          finishedAt: new Date(),
          durationMs: 0,
        },
      });
      return created;
    });
  } catch (err) {
    if (err instanceof SkipStart) return { started: false, reason: err.message };
    if ((err as { code?: string }).code === "P2002") return { started: false, reason: "Este evento já iniciou esta automação" };
    throw err;
  }
  if (replaced) await logStep(run.organizationId, replaced, { id: "-", type: "system" }, "Execução substituída por outra automação", "SKIPPED");
  await prisma.automation.update({ where: { id: input.automationId }, data: { lastRunAt: new Date() } });
  publish(run);
  return { started: true, runId: run.id };
}

class SkipStart extends Error {}

// ───────────── Fila de jobs ─────────────

async function claimJob(): Promise<AutomationJob | null> {
  return prisma.$transaction(async (tx) => {
    // Um job por execução por vez; automações pausadas congelam (exceto testes).
    // "Agora" vem deste processo, o mesmo relógio que gravou runAt: com o relógio do banco alguns ms
    // atrás, um job recém-criado ficaria invisível até a próxima volta.
    const nowUtc = new Date().toISOString();
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT j.id FROM "AutomationJob" j
        JOIN "AutomationRun" r ON r.id = j."runId"
        JOIN "Automation" a ON a.id = r."automationId"
       WHERE j.status = 'PENDING' AND j."runAt" <= ${nowUtc}::timestamp
         AND (a.status <> 'PAUSED' OR r."isTest" = true)
         AND NOT EXISTS (SELECT 1 FROM "AutomationJob" x WHERE x."runId" = j."runId" AND x.status = 'RUNNING')
       ORDER BY j."runAt" ASC
       FOR UPDATE OF j, r SKIP LOCKED
       LIMIT 1`;
    const id = rows[0]?.id;
    if (!id) return null;
    return tx.automationJob.update({ where: { id }, data: { status: "RUNNING", lockedAt: new Date(), lockedBy: WORKER_ID, attempts: { increment: 1 } } });
  });
}

/** Processa os jobs vencidos. Devolve quantos rodaram. */
export async function tick(max = 25): Promise<number> {
  let n = 0;
  while (n < max) {
    const job = await claimJob();
    if (!job) break;
    n++;
    await processJob(job).catch((err) => logger.error({ err, jobId: job.id }, "falha inesperada no motor de automações"));
  }
  return n;
}

/** Jobs presos em RUNNING (processo morreu no meio) voltam para a fila. */
export async function recoverStaleJobs(staleMs = 10 * 60_000) {
  const { count } = await prisma.automationJob.updateMany({ where: { status: "RUNNING", lockedAt: { lt: new Date(Date.now() - staleMs) } }, data: { status: "PENDING", lockedAt: null, lockedBy: null } });
  if (count) logger.warn({ count }, "jobs de automação devolvidos à fila");
  return count;
}

const done = (job: AutomationJob) => prisma.automationJob.update({ where: { id: job.id }, data: { status: "DONE", lockedAt: null, lockedBy: null } });

async function processJob(job: AutomationJob) {
  const run = await prisma.automationRun.findUnique({ where: { id: job.runId }, include: { version: true } });
  if (!run || !(ACTIVE as readonly string[]).includes(run.status) || run.currentNodeId !== job.nodeId) return done(job);
  const graph = parseGraph(run.version.graph);
  const node = graph.nodes.find((n) => n.id === job.nodeId);
  const ctx = (run.context ?? {}) as RunContext;
  if (!node) {
    await done(job);
    return failRun(run, "O módulo não existe nesta versão do fluxo.");
  }
  const handler = NODE_HANDLERS[node.type];
  if (!handler) {
    await done(job);
    return failRun(run, `Módulo sem executor: ${node.type}`);
  }
  // Fim de espera ou resposta só valem para a espera atual (token) e para quem está esperando.
  if (job.kind === "TIMEOUT" && (run.status !== "WAITING" || (job.payload as { token?: string }).token !== ctx.waitToken)) return done(job);
  if (job.kind === "REPLY" && run.status !== "WAITING") return done(job);

  const ec: ExecContext = { run, node, cfg: withDefaults(node), graph, settings: parseSettings(run.version.settings), ctx: { ...ctx }, stepKey: `${run.id}:${node.id}:${ctx.steps ?? 0}` };
  const started = Date.now();
  let result: NodeResult;
  try {
    if (job.kind === "TIMEOUT") {
      result = handler.onTimeout ? await handler.onTimeout(ec) : { type: "stay" };
    } else if (job.kind === "REPLY") {
      const pending = await pendingInbound(run, ec.ctx);
      result = pending.length && handler.onReply ? await handler.onReply(ec, pending) : { type: "stay" };
      // Resposta que não interrompe (espera sem interrupção) ou já tratada: nada a registrar.
      if (result.type === "stay") return done(job);
    } else {
      result = await handler.execute(ec);
    }
  } catch (err) {
    return handleError(job, run, node, err as Error, started);
  }
  await done(job);
  await applyResult(run, node, ec.ctx, result, started, job.kind);
}

async function logStep(
  organizationId: string,
  runId: string,
  node: { id: string; type: string },
  label: string,
  status: "RUNNING" | "WAITING" | "COMPLETED" | "FAILED" | "SKIPPED",
  extra: { output?: Prisma.InputJsonObject; error?: string; durationMs?: number; attempt?: number } = {},
) {
  await prisma.automationStep.create({
    data: {
      organizationId,
      runId,
      nodeId: node.id,
      nodeType: node.type,
      label: label.slice(0, 200),
      status,
      output: extra.output ?? {},
      error: extra.error?.slice(0, 1000),
      attempt: extra.attempt ?? 1,
      finishedAt: status === "RUNNING" ? null : new Date(),
      durationMs: extra.durationMs,
    },
  });
}

/** Encerra os passos que estavam em espera (a linha do tempo mostra quanto tempo durou). */
async function closeWaitingSteps(runId: string) {
  const waiting = await prisma.automationStep.findMany({ where: { runId, status: "WAITING" }, select: { id: true, startedAt: true } });
  for (const s of waiting) {
    await prisma.automationStep.update({ where: { id: s.id }, data: { status: "COMPLETED", finishedAt: new Date(), durationMs: Date.now() - s.startedAt.getTime() } });
  }
}

async function applyResult(run: AutomationRun, node: FlowNode, ctx: RunContext, result: NodeResult, started: number, kind: string) {
  const graph = parseGraph((await prisma.automationVersion.findUniqueOrThrow({ where: { id: run.versionId }, select: { graph: true } })).graph);
  const label = result.label ?? nodeLabel(node);
  const durationMs = Date.now() - started;
  await closeWaitingSteps(run.id);

  if (result.type === "stay") return;

  if (result.type === "wait") {
    const token = randomUUID();
    ctx.waitToken = token;
    await logStep(run.organizationId, run.id, node, label, "WAITING", { output: result.output, durationMs });
    const updated = await prisma.automationRun.update({
      where: { id: run.id },
      data: { status: "WAITING", waitingFor: result.waitingFor, waitUntil: result.until, context: ctx as Prisma.InputJsonObject, error: null },
    });
    await prisma.automationJob.create({ data: { organizationId: run.organizationId, runId: run.id, nodeId: node.id, kind: "TIMEOUT", runAt: result.until, payload: { token } } });
    // Resposta que chegou enquanto o módulo trabalhava: entrega já, em vez de perder.
    if (result.acceptsReply && (await pendingInbound(updated, ctx)).length) await scheduleReply(updated, REPLY_DEBOUNCE_MS);
    publish(updated);
    return;
  }

  if (result.type === "end") {
    await logStep(run.organizationId, run.id, node, label, "COMPLETED", { output: result.output, durationMs });
    await finishRun(run, "COMPLETED", result.outcome, ctx);
    const target = (result.output as { startAutomationId?: string } | undefined)?.startAutomationId;
    if (target) await startLinkedAutomation(run, target);
    return;
  }

  // next
  await logStep(run.organizationId, run.id, node, label, "COMPLETED", { output: result.output, durationMs });
  const target = nextNode(graph, node.id, result.handle);
  ctx.steps = (ctx.steps ?? 0) + 1;
  if (!target) return finishRun(run, "COMPLETED", "completed", ctx);
  if (ctx.steps > MAX_STEPS) return failRun(run, `Mais de ${MAX_STEPS} passos nesta execução: provável loop no fluxo.`);
  const updated = await prisma.automationRun.update({
    where: { id: run.id },
    data: { status: "RUNNING", currentNodeId: target.id, waitingFor: null, waitUntil: null, context: ctx as Prisma.InputJsonObject, error: null },
  });
  await prisma.automationJob.create({ data: { organizationId: run.organizationId, runId: run.id, nodeId: target.id, kind: "EXECUTE", runAt: new Date() } });
  publish(updated);
  void kind;
}

async function handleError(job: AutomationJob, run: AutomationRun, node: FlowNode, err: Error, started: number) {
  const durationMs = Date.now() - started;
  const label = nodeLabel(node);
  if (err instanceof DeferError) {
    // Adiamento previsto: não conta como tentativa.
    await prisma.automationJob.update({ where: { id: job.id }, data: { status: "PENDING", runAt: err.until, attempts: { decrement: 1 }, lockedAt: null, lockedBy: null } });
    const last = await prisma.automationStep.findFirst({ where: { runId: run.id }, orderBy: { startedAt: "desc" }, select: { label: true, status: true } });
    if (!(last?.status === "WAITING" && last.label.startsWith(`${label}: adiado`))) {
      await logStep(run.organizationId, run.id, node, `${label}: adiado`, "WAITING", { output: { until: err.until.toISOString(), reason: err.message }, durationMs });
    }
    const updated = await prisma.automationRun.update({ where: { id: run.id }, data: { status: "WAITING", waitingFor: "TIMER", waitUntil: err.until, error: null } });
    publish(updated);
    return;
  }
  if (err instanceof PermanentError) {
    await done(job);
    await logStep(run.organizationId, run.id, node, `${label}: falhou`, "FAILED", { error: err.message, durationMs, attempt: job.attempts });
    if (err.outcome === "opted_out" || err.outcome === "lead_deleted") return finishRun(run, "CANCELLED", err.outcome, undefined, err.message);
    return failRun(run, err.message, err.outcome);
  }
  // Temporária (ou inesperada): tenta de novo com espera crescente.
  if (!(err instanceof RetryableError)) logger.error({ err, runId: run.id, nodeId: node.id }, "erro inesperado em módulo de automação");
  if (job.attempts >= MAX_ATTEMPTS) {
    await done(job);
    await logStep(run.organizationId, run.id, node, `${label}: falhou após ${job.attempts} tentativas`, "FAILED", { error: err.message, durationMs, attempt: job.attempts });
    return failRun(run, err.message);
  }
  const retryAt = (err as RetryableError).retryAt ?? new Date(Date.now() + BACKOFF_MS[Math.min(job.attempts - 1, BACKOFF_MS.length - 1)]!);
  await prisma.automationJob.update({ where: { id: job.id }, data: { status: "PENDING", runAt: retryAt, lockedAt: null, lockedBy: null } });
  await logStep(run.organizationId, run.id, node, `${label}: nova tentativa agendada`, "FAILED", { error: err.message, durationMs, attempt: job.attempts, output: { retryAt: retryAt.toISOString() } });
  const updated = await prisma.automationRun.update({ where: { id: run.id }, data: { error: `${err.message} Nova tentativa às ${retryAt.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", timeStyle: "short" })}.`.slice(0, 1000) } });
  publish(updated);
}

async function finishRun(run: AutomationRun, status: "COMPLETED" | "CANCELLED" | "FAILED", outcome: string, ctx?: RunContext, error?: string) {
  const updated = await prisma.automationRun.update({
    where: { id: run.id },
    data: { status, outcome, waitingFor: null, waitUntil: null, completedAt: new Date(), ...(ctx ? { context: ctx as Prisma.InputJsonObject } : {}), ...(error !== undefined ? { error: error.slice(0, 1000) } : status === "COMPLETED" ? { error: null } : {}) },
  });
  await prisma.automationJob.updateMany({ where: { runId: run.id, status: "PENDING" }, data: { status: "CANCELLED" } });
  await prisma.automationLock.deleteMany({ where: { leadId: run.leadId, runId: run.id } });
  publish(updated);
}

const failRun = (run: AutomationRun, message: string, outcome = "error") => finishRun(run, "FAILED", outcome, undefined, message);

async function startLinkedAutomation(run: AutomationRun, automationId: string) {
  const target = await prisma.automation.findFirst({ where: { id: automationId, organizationId: run.organizationId, deletedAt: null } });
  if (!target?.publishedVersionId || target.status !== "ACTIVE") {
    await logStep(run.organizationId, run.id, { id: "-", type: "system" }, "A automação de destino não está ativa: nada foi iniciado", "FAILED");
    return;
  }
  const r = await startRun({
    organizationId: run.organizationId,
    automationId: target.id,
    versionId: target.publishedVersionId,
    leadId: run.leadId,
    triggerType: "automation",
    triggerData: { fromAutomationId: run.automationId, fromRunId: run.id },
    idempotencyKey: `link:${run.id}:${target.id}`,
  });
  await logStep(run.organizationId, run.id, { id: "-", type: "system" }, r.started ? `Automação "${target.name}" iniciada` : `Automação "${target.name}" não iniciada: ${r.reason}`, r.started ? "COMPLETED" : "SKIPPED");
}

// ───────────── Respostas, pessoas e falhas de envio ─────────────

async function scheduleReply(run: AutomationRun, delayMs: number) {
  const exists = await prisma.automationJob.findFirst({ where: { runId: run.id, kind: "REPLY", status: "PENDING", nodeId: run.currentNodeId! } });
  if (exists) return;
  await prisma.automationJob.create({ data: { organizationId: run.organizationId, runId: run.id, nodeId: run.currentNodeId!, kind: "REPLY", runAt: new Date(Date.now() + delayMs) } });
}

export const activeRunForLead = (organizationId: string, leadId: string) =>
  prisma.automationRun.findFirst({ where: { organizationId, leadId, status: { in: [...ACTIVE] } }, orderBy: { startedAt: "desc" } });

/**
 * Resposta do contato. Se ele está numa execução esperando (espera programada que interrompe, aguardar
 * resposta, agente de IA), a resposta é entregue àquele módulo — e o follow-up que estava agendado não
 * sai. Devolve true quando a resposta foi consumida por uma execução ativa.
 */
export async function routeInbound(organizationId: string, leadId: string): Promise<boolean> {
  const run = await activeRunForLead(organizationId, leadId);
  if (!run) return false;
  if (run.status === "WAITING" && run.currentNodeId) await scheduleReply(run, REPLY_DEBOUNCE_MS);
  // RUNNING: o módulo atual ou o próximo que esperar resposta encontra a mensagem pendente.
  return true;
}

/** Uma pessoa escreveu para o contato: automações configuradas para isso param. */
export async function onHumanMessage(organizationId: string, leadId: string) {
  const run = await activeRunForLead(organizationId, leadId);
  if (!run) return;
  const version = await prisma.automationVersion.findUnique({ where: { id: run.versionId }, select: { settings: true } });
  if (!parseSettings(version?.settings).stopOnHumanReply) return;
  await logStep(organizationId, run.id, { id: run.currentNodeId ?? "-", type: "system" }, "Uma pessoa assumiu a conversa — automação encerrada", "COMPLETED");
  await finishRun(run, "CANCELLED", "human_took_over", undefined, "Atendimento assumido por uma pessoa");
}

export async function onMessageFailed(organizationId: string, runId: string, error: string) {
  const run = await prisma.automationRun.findFirst({ where: { id: runId, organizationId } });
  if (!run) return;
  await logStep(organizationId, run.id, { id: run.currentNodeId ?? "-", type: "system" }, "Falha no envio de uma mensagem", "FAILED", { error });
  if ((ACTIVE as readonly string[]).includes(run.status) && /n[aã]o tem WhatsApp/i.test(error)) {
    await finishRun(run, "FAILED", "no_whatsapp", undefined, "Este número não tem WhatsApp");
  }
}

// ───────────── Ações do usuário ─────────────

export async function cancelRun(organizationId: string, runId: string, by: string) {
  const run = await prisma.automationRun.findFirst({ where: { id: runId, organizationId } });
  if (!run || !(ACTIVE as readonly string[]).includes(run.status)) return false;
  await logStep(organizationId, run.id, { id: run.currentNodeId ?? "-", type: "system" }, `Execução cancelada por ${by}`, "SKIPPED");
  await finishRun(run, "CANCELLED", "cancelled", undefined, "Cancelada manualmente");
  return true;
}

/** Tenta de novo, a partir do módulo que falhou, uma execução com erro. */
export async function retryRun(organizationId: string, runId: string): Promise<{ ok: boolean; reason?: string }> {
  const run = await prisma.automationRun.findFirst({ where: { id: runId, organizationId } });
  if (!run || run.status !== "FAILED" || !run.currentNodeId) return { ok: false, reason: "Só execuções com erro podem ser tentadas de novo." };
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${run.leadId}))`;
      const lock = await tx.automationLock.findUnique({ where: { leadId: run.leadId } });
      if (lock && lock.runId !== run.id) {
        const holder = await tx.automationRun.findUnique({ where: { id: lock.runId }, select: { status: true } });
        if (holder && (ACTIVE as readonly string[]).includes(holder.status)) throw new SkipStart("O lead está em outra automação agora.");
      }
      await tx.automationLock.upsert({ where: { leadId: run.leadId }, create: { leadId: run.leadId, organizationId, runId: run.id, expiresAt: new Date(Date.now() + 365 * 86_400_000) }, update: { runId: run.id } });
      await tx.automationRun.update({ where: { id: run.id }, data: { status: "RUNNING", error: null, outcome: null, completedAt: null, waitingFor: null, waitUntil: null } });
      await tx.automationJob.create({ data: { organizationId, runId: run.id, nodeId: run.currentNodeId!, kind: "EXECUTE", runAt: new Date() } });
    });
  } catch (err) {
    if (err instanceof SkipStart) return { ok: false, reason: err.message };
    throw err;
  }
  await logStep(organizationId, run.id, { id: run.currentNodeId, type: "system" }, "Nova tentativa solicitada", "COMPLETED");
  return { ok: true };
}

/** Pausar/excluir automação: excluir encerra as execuções; pausar congela (os jobs esperam). */
export async function cancelAutomationRuns(organizationId: string, automationId: string, reason: string) {
  const runs = await prisma.automationRun.findMany({ where: { organizationId, automationId, status: { in: [...ACTIVE] } } });
  for (const run of runs) {
    await logStep(organizationId, run.id, { id: run.currentNodeId ?? "-", type: "system" }, reason, "SKIPPED");
    await finishRun(run, "CANCELLED", "cancelled", undefined, reason);
  }
  return runs.length;
}
