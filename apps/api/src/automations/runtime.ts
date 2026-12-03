import type { AutomationRun, Prisma } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import type { FlowGraph, FlowNode } from "./graph.js";
import type { AutomationSettings } from "./settings.js";

/** Estado persistido da execução (AutomationRun.context). */
export interface RunContext {
  /** Módulos executados (proteção contra loops). */
  steps?: number;
  /** Instante da última resposta já tratada por algum módulo. Respostas mais novas estão "pendentes". */
  handledInboundAt?: string;
  /**
   * Instante da mensagem que disparou o gatilho. Ela só conta como resposta enquanto a automação
   * não mandou nada (ex.: agente de IA logo após o gatilho responde o que o cliente perguntou).
   * Depois da primeira mensagem enviada, quem espera resposta espera uma mensagem nova.
   */
  triggerInboundAt?: string;
  /** Última mensagem enviada pela automação. */
  lastOutboundAt?: string;
  intent?: string;
  intentReason?: string;
  /** Mensagens enviadas por agente de IA, por módulo. */
  agentSent?: Record<string, number>;
  [key: string]: unknown;
}

export type NodeResult =
  | { type: "next"; handle: string; output?: Prisma.InputJsonObject; label?: string }
  | { type: "wait"; waitingFor: "TIMER" | "REPLY"; until: Date; output?: Prisma.InputJsonObject; label?: string; acceptsReply?: boolean }
  | { type: "stay"; output?: Prisma.InputJsonObject; label?: string }
  | { type: "end"; outcome: string; output?: Prisma.InputJsonObject; label?: string };

export interface InboundMessage {
  id: string;
  body: string;
  createdAt: Date;
}

export interface ExecContext {
  run: AutomationRun;
  node: FlowNode;
  cfg: Record<string, unknown>;
  graph: FlowGraph;
  settings: AutomationSettings;
  /** Mutável: salvo junto com o resultado do módulo. */
  ctx: RunContext;
  /** Chave estável para idempotência dos envios deste passo. */
  stepKey: string;
}

export interface NodeHandler {
  execute(ec: ExecContext): Promise<NodeResult>;
  /** Fim do prazo de uma espera. */
  onTimeout?(ec: ExecContext): Promise<NodeResult>;
  /** Chegou resposta do contato enquanto o módulo esperava. */
  onReply?(ec: ExecContext, pending: InboundMessage[]): Promise<NodeResult>;
}

/** Respostas do contato ainda não tratadas por nenhum módulo desta execução. */
export async function pendingInbound(run: AutomationRun, ctx: RunContext): Promise<InboundMessage[]> {
  const since = ctx.triggerInboundAt && !ctx.lastOutboundAt
    ? new Date(new Date(ctx.triggerInboundAt).getTime() - 1)
    : ctx.handledInboundAt ? new Date(ctx.handledInboundAt) : run.startedAt;
  return prisma.whatsAppMessage.findMany({
    where: { organizationId: run.organizationId, direction: "INBOUND", conversation: { leadId: run.leadId }, createdAt: { gt: since } },
    orderBy: { createdAt: "asc" },
    take: 20,
    select: { id: true, body: true, createdAt: true },
  });
}

export function markHandled(ctx: RunContext, messages: InboundMessage[]) {
  const last = messages.at(-1);
  if (last) {
    ctx.handledInboundAt = last.createdAt.toISOString();
    delete ctx.triggerInboundAt;
  }
}

/**
 * Um módulo que começa a esperar resposta responde à última mensagem enviada: o que o cliente
 * escreveu antes dela (ex.: a 2ª parte de um relato, enquanto o vídeo saía) já não é resposta a ela.
 */
export function listenFromLastOutbound(ctx: RunContext) {
  if (!ctx.lastOutboundAt) return;
  if (!ctx.handledInboundAt || ctx.handledInboundAt < ctx.lastOutboundAt) ctx.handledInboundAt = ctx.lastOutboundAt;
  delete ctx.triggerInboundAt;
}

/** Última resposta do contato (tratada ou não) desde o início da execução. */
export async function lastInbound(run: AutomationRun) {
  return prisma.whatsAppMessage.findFirst({
    where: { organizationId: run.organizationId, direction: "INBOUND", conversation: { leadId: run.leadId } },
    orderBy: { createdAt: "desc" },
    select: { id: true, body: true, createdAt: true },
  });
}

export const cfgString = (cfg: Record<string, unknown>, key: string, fallback = "") => (typeof cfg[key] === "string" ? (cfg[key] as string) : fallback);
export const cfgNumber = (cfg: Record<string, unknown>, key: string, fallback: number) => (typeof cfg[key] === "number" && Number.isFinite(cfg[key]) ? (cfg[key] as number) : fallback);
export const cfgBool = (cfg: Record<string, unknown>, key: string, fallback: boolean) => (typeof cfg[key] === "boolean" ? (cfg[key] as boolean) : fallback);
export const cfgList = (cfg: Record<string, unknown>, key: string): string[] => (Array.isArray(cfg[key]) ? (cfg[key] as unknown[]).filter((x): x is string => typeof x === "string") : []);

export const normalize = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
