import { createContext, useContext } from "react";
import { Graph, layout } from "@dagrejs/dagre";
import type { Edge, Node } from "@xyflow/react";
import type { EditorOptions, FieldDef, FlowGraph, GraphIssue, MediaAsset, ModuleDef } from "../types";

export interface ModuleNodeData extends Record<string, unknown> {
  moduleType: string;
  label?: string;
  config: Record<string, unknown>;
}
export type ModuleNode = Node<ModuleNodeData, "module">;
export type FlowEdgeRF = Edge;

export type RunNodeState = "done" | "current" | "failed" | "waiting";

/** Ações que os nós disparam direto do canvas (estáveis entre renderizações). */
export interface EditorActions {
  removeEdge: (id: string) => void;
  setConfig: (nodeId: string, key: string, value: unknown) => void;
  setLabel: (nodeId: string, label: string) => void;
  duplicate: (nodeId: string) => void;
  remove: (nodeId: string) => void;
  openDetails: (nodeId: string) => void;
  mediaUploaded: (assets: MediaAsset[]) => void;
}

/** Dados compartilhados com os nós do canvas (sem recriar os nós a cada validação ou execução). */
export interface EditorCtx {
  modules: Map<string, ModuleDef>;
  options: EditorOptions | undefined;
  issues: Map<string, GraphIssue[]>;
  runState: Map<string, RunNodeState>;
  /** Há uma execução em destaque no canvas (módulos fora do caminho ficam apagados). */
  runOn: boolean;
  /** Número de cada nó (ordem de criação), mostrado no cabeçalho. */
  order: Map<string, number>;
  selfId: string;
  actions: EditorActions;
}
const noop = () => undefined;
export const EditorContext = createContext<EditorCtx>({
  modules: new Map(),
  options: undefined,
  issues: new Map(),
  runState: new Map(),
  runOn: false,
  order: new Map(),
  selfId: "",
  actions: { removeEdge: noop, setConfig: noop, setLabel: noop, duplicate: noop, remove: noop, openDetails: noop, mediaUploaded: noop },
});
export const useEditor = () => useContext(EditorContext);

export const newId = (prefix = "n") => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;

export function toRF(g: FlowGraph): { nodes: ModuleNode[]; edges: FlowEdgeRF[] } {
  return {
    nodes: g.nodes.map((n) => ({ id: n.id, type: "module", position: n.position, data: { moduleType: n.type, label: n.data.label, config: n.data.config ?? {} } })),
    edges: g.edges.map((e) => ({ id: e.id, source: e.source, sourceHandle: e.sourceHandle ?? "out", target: e.target, targetHandle: e.targetHandle ?? null })),
  };
}

export function fromRF(nodes: ModuleNode[], edges: FlowEdgeRF[]): FlowGraph {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.data.moduleType,
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      data: { ...(n.data.label?.trim() ? { label: n.data.label.trim() } : {}), config: n.data.config },
    })),
    edges: edges.map((e) => ({ id: e.id, source: e.source, sourceHandle: e.sourceHandle ?? "out", target: e.target, targetHandle: e.targetHandle ?? null })),
  };
}

export const NODE_WIDTH = 280;

/** Organiza o fluxo da esquerda para a direita (dagre), respeitando a ordem das saídas. */
export function autoLayout(nodes: ModuleNode[], edges: FlowEdgeRF[]): ModuleNode[] {
  const g = new Graph();
  g.setGraph({ rankdir: "LR", nodesep: 40, ranksep: 110, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: n.measured?.width ?? NODE_WIDTH, height: n.measured?.height ?? 180 });
  for (const e of edges) g.setEdge(e.source, e.target);
  layout(g);
  return nodes.map((n) => {
    const p = g.node(n.id) as { x: number; y: number; width: number; height: number } | undefined;
    if (!p) return n;
    return { ...n, position: { x: Math.round(p.x - p.width / 2), y: Math.round(p.y - p.height / 2) } };
  });
}

const UNIT: Record<string, [string, string]> = { seconds: ["segundo", "segundos"], minutes: ["minuto", "minutos"], hours: ["hora", "horas"], days: ["dia", "dias"] };

export const valueOf = (def: ModuleDef, config: Record<string, unknown>, key: string) => config[key] ?? def.fields.find((f) => f.key === key)?.default;

export function fieldVisible(def: ModuleDef, f: FieldDef, config: Record<string, unknown>) {
  if (!f.showIf) return true;
  return f.showIf.values.includes(valueOf(def, config, f.showIf.key));
}

const snippet = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Resumo de uma linha da configuração, mostrado no nó. */
export function summarize(def: ModuleDef, config: Record<string, unknown>, options: EditorOptions | undefined): string | null {
  if (def.type === "control.wait") {
    if (valueOf(def, config, "mode") === "until_time") return `Até as ${String(valueOf(def, config, "time") ?? "09:00")}`;
    const amount = Number(valueOf(def, config, "amount") ?? 0);
    const unit = UNIT[String(valueOf(def, config, "unit") ?? "hours")] ?? ["", ""];
    return amount ? `${amount} ${amount === 1 ? unit[0] : unit[1]}` : null;
  }
  for (const f of def.fields) {
    if (!fieldVisible(def, f, config)) continue;
    const v = valueOf(def, config, f.key);
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
    switch (f.type) {
      case "message":
      case "textarea":
      case "text":
        if (f.default !== undefined && v === f.default && f.type === "textarea") continue;
        return snippet(String(v));
      case "messageList":
        return `${(v as unknown[]).length} versões da mensagem`;
      case "keywords":
        return snippet((v as string[]).join(", "));
      case "select":
        return f.options?.find((o) => o.value === v)?.label ?? null;
      case "multiselect":
        return snippet((v as string[]).map((x) => f.options?.find((o) => o.value === x)?.label ?? x).join(", "));
      case "stage":
        return options?.stages.find((s) => s.id === v)?.name ?? "Etapa removida";
      case "tag":
        return options?.tags.find((s) => s.id === v)?.name ?? "Etiqueta removida";
      case "member":
        return options?.members.find((s) => s.id === v)?.name ?? null;
      case "agent":
        return options?.agents.find((s) => s.id === v)?.name ?? "Agente removido";
      case "automation":
        return options?.automations.find((s) => s.id === v)?.name ?? "Automação removida";
      case "media":
        return options?.media.find((s) => s.id === v)?.name ?? "Arquivo removido";
      case "mediaList":
        return `${(v as unknown[]).length} materiais`;
      case "customField":
        return options?.customFields.find((c) => c.key === v)?.label ?? String(v);
      case "routes":
        return (v as { label?: string }[]).map((r) => r.label?.trim() || "caminho").join(" · ");
      case "paths":
        return (v as { label: string; weight: number }[]).map((p) => `${p.label} ${p.weight}%`).join(" · ");
      case "number":
        return `${f.label}: ${v}`;
      default:
        continue;
    }
  }
  return null;
}

/** Problemas de configuração que dá para apontar sem chamar a API (o servidor faz a validação completa). */
export function localIssues(def: ModuleDef | undefined, config: Record<string, unknown>): string[] {
  if (!def) return ["Módulo desconhecido"];
  const out: string[] = [];
  for (const f of def.fields) {
    if (!f.required || !fieldVisible(def, f, config)) continue;
    const v = valueOf(def, config, f.key);
    const empty = v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.filter((x) => (typeof x === "string" ? x.trim() : x)).length);
    if (empty) out.push(`Preencha "${f.label}"`);
  }
  return out;
}
