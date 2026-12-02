import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { MODULE_MAP, outputsFor, type FieldDef } from "./catalog.js";

export const nodeSchema = z.object({
  id: z.string().min(1).max(60),
  type: z.string().min(1).max(60),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
  data: z.object({
    label: z.string().max(120).optional(),
    config: z.record(z.string(), z.unknown()).default({}),
  }),
});

export const edgeSchema = z.object({
  id: z.string().min(1).max(160),
  source: z.string().min(1).max(60),
  sourceHandle: z.string().max(60).nullable().optional(),
  target: z.string().min(1).max(60),
  targetHandle: z.string().max(60).nullable().optional(),
});

export const graphSchema = z.object({
  nodes: z.array(nodeSchema).max(200, "Uma automação pode ter até 200 módulos"),
  edges: z.array(edgeSchema).max(400),
});

export type FlowNode = z.infer<typeof nodeSchema>;
export type FlowEdge = z.infer<typeof edgeSchema>;
export type FlowGraph = z.infer<typeof graphSchema>;

export interface GraphIssue {
  nodeId?: string;
  severity: "error" | "warning";
  message: string;
}

export const parseGraph = (raw: unknown): FlowGraph => graphSchema.parse(raw ?? { nodes: [], edges: [] });

export const nodeLabel = (n: FlowNode) => n.data.label?.trim() || MODULE_MAP.get(n.type)?.label || n.type;
export const triggerOf = (g: FlowGraph) => g.nodes.find((n) => MODULE_MAP.get(n.type)?.category === "trigger");

/** Próximo módulo ligado à saída `handle` (cada saída tem no máximo uma conexão). */
export function nextNode(g: FlowGraph, nodeId: string, handle: string): FlowNode | null {
  const edge = g.edges.find((e) => e.source === nodeId && (e.sourceHandle ?? "out") === handle);
  return edge ? (g.nodes.find((n) => n.id === edge.target) ?? null) : null;
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const configValue = (cfg: Record<string, unknown>, f: FieldDef) => (cfg[f.key] === undefined ? f.default : cfg[f.key]);
function visible(cfg: Record<string, unknown>, f: FieldDef, fields: FieldDef[]) {
  if (!f.showIf) return true;
  const dep = fields.find((d) => d.key === f.showIf!.key);
  const v = dep ? configValue(cfg, dep) : cfg[f.showIf.key];
  return f.showIf.values.includes(v);
}

/**
 * Validação antes de ativar: gatilho, configuração obrigatória, conexões, caminhos sem saída e
 * referências (mídia, agente, etapa, etiqueta, automação) que precisam existir na organização.
 */
export async function validateGraph(organizationId: string, g: FlowGraph, selfAutomationId?: string): Promise<GraphIssue[]> {
  const issues: GraphIssue[] = [];
  const triggers = g.nodes.filter((n) => MODULE_MAP.get(n.type)?.category === "trigger");
  if (triggers.length === 0) issues.push({ severity: "error", message: "Adicione um gatilho: é ele que inicia a automação." });
  if (triggers.length > 1) for (const t of triggers.slice(1)) issues.push({ nodeId: t.id, severity: "error", message: "Use um único gatilho por automação. Crie outra automação para outro gatilho." });

  const ids = new Set(g.nodes.map((n) => n.id));
  if (ids.size !== g.nodes.length) issues.push({ severity: "error", message: "Há módulos com o mesmo identificador." });

  const refs = { media: new Set<string>(), agents: new Set<string>(), stages: new Set<string>(), tags: new Set<string>(), members: new Set<string>(), automations: new Set<string>(), fields: new Set<string>() };
  let needsAi = false;

  for (const n of g.nodes) {
    const def = MODULE_MAP.get(n.type);
    const label = nodeLabel(n);
    if (!def) {
      issues.push({ nodeId: n.id, severity: "error", message: `Módulo desconhecido (${n.type}).` });
      continue;
    }
    if (def.requiresAi) needsAi = true;
    const cfg = n.data.config;
    for (const f of def.fields) {
      if (!visible(cfg, f, def.fields)) continue;
      const v = configValue(cfg, f);
      if (f.required && isEmpty(v)) {
        issues.push({ nodeId: n.id, severity: "error", message: `"${label}": preencha "${f.label}".` });
        continue;
      }
      if (isEmpty(v)) continue;
      if (f.type === "number" && (typeof v !== "number" || Number.isNaN(v) || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max))) {
        issues.push({ nodeId: n.id, severity: "error", message: `"${label}": "${f.label}" deve ser um número${f.min !== undefined ? ` entre ${f.min} e ${f.max}` : ""}.` });
      }
      if (f.type === "media" && typeof v === "string") refs.media.add(v);
      if (f.type === "mediaList" && Array.isArray(v)) v.forEach((m) => typeof m === "string" && refs.media.add(m));
      if (f.type === "agent" && typeof v === "string") refs.agents.add(v);
      if (f.type === "stage" && typeof v === "string") refs.stages.add(v);
      if (f.type === "tag" && typeof v === "string") refs.tags.add(v);
      if (f.type === "member" && typeof v === "string") refs.members.add(v);
      if (f.type === "customField" && typeof v === "string") refs.fields.add(v);
      if (f.type === "automation" && typeof v === "string") {
        if (v === selfAutomationId) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": a automação não pode iniciar a si mesma.` });
        refs.automations.add(v);
      }
      if (f.type === "messageList" && (!Array.isArray(v) || v.filter((s) => typeof s === "string" && s.trim()).length === 0)) {
        issues.push({ nodeId: n.id, severity: "error", message: `"${label}": escreva ao menos uma versão da mensagem.` });
      }
      if (f.type === "routes") {
        const routes = Array.isArray(v) ? (v as { label?: string; keywords?: unknown }[]) : [];
        if (!routes.length) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": crie pelo menos um caminho.` });
        routes.forEach((r, i) => {
          const words = Array.isArray(r.keywords) ? r.keywords.filter((k) => typeof k === "string" && k.trim()) : [];
          if (!words.length) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": o caminho "${r.label?.trim() || i + 1}" precisa de pelo menos uma palavra.` });
        });
      }
      if (f.type === "paths") {
        const paths = Array.isArray(v) ? (v as { id?: string; weight?: number }[]) : [];
        if (paths.length < 2) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": crie pelo menos dois caminhos.` });
        else if (paths.some((p) => typeof p.weight !== "number" || p.weight <= 0)) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": todo caminho precisa de peso maior que zero.` });
      }
    }
    if (n.type === "control.wait") {
      const ws = cfg.windowStart as number | undefined;
      const we = cfg.windowEnd as number | undefined;
      if (typeof ws === "number" && typeof we === "number" && ws >= we) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": o fim da janela de envio deve ser depois do início.` });
    }
    if (n.type === "control.condition") {
      const subject = (cfg.subject as string) ?? "stage";
      const need: Record<string, string> = { stage: "stageId", tag: "tagId", interest: "interest", custom_field: "fieldKey", intent: "intent" };
      if (need[subject] && isEmpty(cfg[need[subject]!])) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": escolha o valor a comparar.` });
    }

    // Conexões: saídas válidas, no máximo uma ligação por saída, e caminhos sem saída.
    const outs = outputsFor(n.type, cfg);
    const outgoing = g.edges.filter((e) => e.source === n.id);
    for (const e of outgoing) {
      if (!outs.some((o) => o.id === (e.sourceHandle ?? "out"))) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": há uma conexão saindo de uma saída que não existe mais. Remova-a.` });
    }
    for (const o of outs) {
      const links = outgoing.filter((e) => (e.sourceHandle ?? "out") === o.id);
      if (links.length > 1) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": a saída "${o.label}" tem mais de uma conexão. Use "Divisão de caminhos" para ramificar.` });
    }
    if (def.category === "control" && ["control.condition", "control.wait_reply", "control.replied", "control.keywords", "control.reply_router"].includes(n.type)) {
      if (outgoing.length === 0) issues.push({ nodeId: n.id, severity: "error", message: `"${label}": conecte pelo menos um dos caminhos.` });
    }
    if (def.category !== "trigger" && !g.edges.some((e) => e.target === n.id)) {
      issues.push({ nodeId: n.id, severity: "warning", message: `"${label}" não está conectado a nada antes dele e nunca será executado.` });
    }
    if (outs.length > 0 && outgoing.length === 0 && def.category !== "trigger") {
      issues.push({ nodeId: n.id, severity: "warning", message: `"${label}" não tem próximo passo: a automação termina depois dele.` });
    }
    if (def.category === "trigger" && outgoing.length === 0) issues.push({ nodeId: n.id, severity: "error", message: "Conecte o gatilho ao primeiro passo do fluxo." });
  }
  for (const e of g.edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) issues.push({ severity: "error", message: "Há uma conexão apontando para um módulo que não existe." });
    if (e.source === e.target) issues.push({ nodeId: e.source, severity: "error", message: "Um módulo não pode se conectar a ele mesmo." });
    const target = g.nodes.find((n) => n.id === e.target);
    if (target && MODULE_MAP.get(target.type)?.category === "trigger") issues.push({ nodeId: target.id, severity: "error", message: "O gatilho não pode receber conexões: ele é sempre o início." });
  }

  // Referências que precisam existir nesta organização.
  const [media, agents, stages, tags, members, automations, fields, ai] = await Promise.all([
    refs.media.size ? prisma.mediaAsset.findMany({ where: { organizationId, id: { in: [...refs.media].filter(isUuid) }, deletedAt: null }, select: { id: true } }) : [],
    refs.agents.size ? prisma.conversationAgent.findMany({ where: { organizationId, id: { in: [...refs.agents].filter(isUuid) }, isActive: true }, select: { id: true } }) : [],
    refs.stages.size ? prisma.pipelineStage.findMany({ where: { organizationId, id: { in: [...refs.stages].filter(isUuid) } }, select: { id: true } }) : [],
    refs.tags.size ? prisma.tag.findMany({ where: { organizationId, id: { in: [...refs.tags].filter(isUuid) } }, select: { id: true } }) : [],
    refs.members.size ? prisma.membership.findMany({ where: { organizationId, userId: { in: [...refs.members].filter(isUuid) } }, select: { userId: true } }) : [],
    refs.automations.size ? prisma.automation.findMany({ where: { organizationId, id: { in: [...refs.automations].filter(isUuid) }, deletedAt: null }, select: { id: true, publishedVersionId: true } }) : [],
    refs.fields.size ? prisma.customFieldDefinition.findMany({ where: { organizationId, key: { in: [...refs.fields] } }, select: { key: true } }) : [],
    needsAi ? prisma.integration.findUnique({ where: { organizationId_provider: { organizationId, provider: "AI_ANTHROPIC" } }, select: { encryptedCredentials: true, status: true } }) : null,
  ]);
  const found = {
    media: new Set(media.map((m) => m.id)),
    agents: new Set(agents.map((a) => a.id)),
    stages: new Set(stages.map((s) => s.id)),
    tags: new Set(tags.map((t) => t.id)),
    members: new Set(members.map((m) => m.userId)),
    automations: new Set(automations.map((a) => a.id)),
    fields: new Set(fields.map((f) => f.key)),
  };
  const missing: Record<keyof typeof refs, string> = {
    media: "um arquivo da biblioteca que não existe mais",
    agents: "um agente de IA inexistente ou desativado",
    stages: "uma etapa do CRM que não existe mais",
    tags: "uma etiqueta que não existe mais",
    members: "uma pessoa que não faz mais parte da equipe",
    automations: "uma automação que não existe mais",
    fields: "um campo personalizado que não existe mais",
  };
  for (const n of g.nodes) {
    const def = MODULE_MAP.get(n.type);
    if (!def) continue;
    for (const f of def.fields) {
      if (!visible(n.data.config, f, def.fields)) continue;
      const v = configValue(n.data.config, f);
      if (isEmpty(v)) continue;
      const kind = ({ media: "media", mediaList: "media", agent: "agents", stage: "stages", tag: "tags", member: "members", automation: "automations", customField: "fields" } as const)[f.type as "media"];
      if (!kind) continue;
      const values = Array.isArray(v) ? v : [v];
      if (values.some((x) => typeof x === "string" && !found[kind].has(x))) issues.push({ nodeId: n.id, severity: "error", message: `"${nodeLabel(n)}" usa ${missing[kind]} em "${f.label}".` });
    }
    if (n.type === "control.start_automation") {
      const target = automations.find((a) => a.id === n.data.config.automationId);
      if (target && !target.publishedVersionId) issues.push({ nodeId: n.id, severity: "error", message: `"${nodeLabel(n)}": a automação escolhida ainda não foi publicada.` });
    }
  }
  if (needsAi && !ai?.encryptedCredentials) {
    issues.push({ severity: "error", message: "Este fluxo usa agentes de IA: cadastre a chave da IA em Configurações → Inteligência dos agentes." });
  } else if (needsAi && ai?.status === "INVALID") {
    issues.push({ severity: "error", message: "A chave de IA cadastrada está com problema. Confira em Configurações." });
  }
  return issues;
}

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
