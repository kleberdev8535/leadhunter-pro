import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type ModuleCategory = "trigger" | "message" | "ai" | "control" | "crm";
export type FieldType =
  | "text"
  | "textarea"
  | "message"
  | "messageList"
  | "number"
  | "boolean"
  | "select"
  | "multiselect"
  | "media"
  | "mediaList"
  | "stage"
  | "tag"
  | "member"
  | "agent"
  | "automation"
  | "customField"
  | "keywords"
  | "time"
  | "weekdays"
  | "paths"
  | "routes";
export type MediaKind = "IMAGE" | "AUDIO" | "VIDEO" | "DOCUMENT";

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  default?: unknown;
  min?: number;
  max?: number;
  mediaKind?: MediaKind;
  agentRole?: string;
  showIf?: { key: string; values: unknown[] };
}
export interface OutputDef {
  id: string;
  label: string;
}
export interface ModuleDef {
  type: string;
  category: ModuleCategory;
  label: string;
  description: string;
  fields: FieldDef[];
  outputs: OutputDef[];
  dynamicOutputs?: "paths" | "intents" | "routes";
  requiresAi?: boolean;
}

export interface FlowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: { label?: string; config: Record<string, unknown> };
}
export interface FlowEdge {
  id: string;
  source: string;
  sourceHandle?: string | null;
  target: string;
  targetHandle?: string | null;
}
export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export type AutomationStatus = "DRAFT" | "ACTIVE" | "PAUSED";
export type RunStatus = "RUNNING" | "WAITING" | "COMPLETED" | "FAILED" | "CANCELLED";

export interface AutomationSettings {
  respectBusinessHours: boolean;
  stopOnHumanReply: boolean;
  allowReentry: boolean;
  whenLeadBusy: "skip" | "replace";
  maxMessagesPerRun: number;
}

export interface AutomationSummary {
  id: string;
  name: string;
  description: string | null;
  status: AutomationStatus;
  published: boolean;
  triggerType: string | null;
  modules: number;
  leads: number;
  runs: number;
  active: number;
  failed: number;
  completionRate: number | null;
  lastRunAt: string | null;
  updatedAt: string;
}

export interface AutomationDetail {
  id: string;
  name: string;
  description: string | null;
  status: AutomationStatus;
  graph: FlowGraph;
  settings: AutomationSettings;
  published: { id: string; version: number; createdAt: string } | null;
  hasUnpublishedChanges: boolean;
  updatedAt: string;
}

export interface GraphIssue {
  nodeId?: string;
  severity: "error" | "warning";
  message: string;
}

export interface MediaAsset {
  id: string;
  name: string;
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
  folderId?: string | null;
  createdAt?: string;
}

export interface EditorOptions {
  stages: { id: string; name: string; color: string | null; kind: string }[];
  tags: { id: string; name: string; color: string | null }[];
  members: { id: string; name: string }[];
  customFields: { key: string; label: string; type: string; options: unknown }[];
  agents: { id: string; name: string; role: string; isActive: boolean }[];
  automations: { id: string; name: string; status: AutomationStatus; published: boolean }[];
  media: MediaAsset[];
  variables: { key: string; label: string }[];
  aiConfigured: boolean;
  whatsappConnected: boolean;
}

export interface RunSummary {
  id: string;
  automation: { id: string; name: string };
  lead: { id: string; companyName: string; contactName: string | null; phone: string | null };
  status: RunStatus;
  isTest: boolean;
  currentNodeId: string | null;
  waitingFor: string | null;
  waitUntil: string | null;
  triggerType: string;
  outcome: string | null;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
  updatedAt: string;
}

export interface RunStep {
  id: string;
  nodeId: string;
  nodeType: string;
  label: string;
  status: string;
  output: unknown;
  error: string | null;
  attempt: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface RunDetail extends RunSummary {
  version: { number: number; isTest: boolean };
  graph: FlowGraph;
  context: Record<string, unknown>;
  steps: RunStep[];
  messages: { id: string; body: string; status: string; mediaKind: string | null; error: string | null; sendAfter: string | null; sentAt: string | null; createdAt: string }[];
  scheduled: { kind: string; nodeId: string; runAt: string }[];
}

export interface RunsOverview {
  days: number;
  leadsInAutomation: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  followUpsScheduled: number;
  messagesSent: number;
  repliesReceived: number;
  converted: number;
}

export interface ConversationAgent {
  id: string;
  role: string;
  name: string;
  instructions: string;
  knowledgeBase: string;
  tone: string;
  isActive: boolean;
}

export const AGENT_ROLE_LABEL: Record<string, string> = {
  ATTENDANCE: "Atendimento",
  SALES: "Vendas",
  FOLLOW_UP: "Follow-up",
  OBJECTIONS: "Objeções",
  QUALIFICATION: "Qualificação",
  INTENT: "Classificação de intenção",
};

export const STATUS_LABEL: Record<AutomationStatus, string> = { DRAFT: "Rascunho", ACTIVE: "Ativa", PAUSED: "Pausada" };
export const STATUS_TONE: Record<AutomationStatus, "neutral" | "success" | "warning"> = { DRAFT: "neutral", ACTIVE: "success", PAUSED: "warning" };

export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  RUNNING: "Executando",
  WAITING: "Aguardando",
  COMPLETED: "Concluída",
  FAILED: "Falhou",
  CANCELLED: "Cancelada",
};
export const RUN_STATUS_TONE: Record<RunStatus, "primary" | "warning" | "success" | "danger" | "neutral"> = {
  RUNNING: "primary",
  WAITING: "warning",
  COMPLETED: "success",
  FAILED: "danger",
  CANCELLED: "neutral",
};

export const WAITING_LABEL: Record<string, string> = { TIMER: "tempo de espera", REPLY: "resposta do cliente", SEND: "envio da mensagem" };

/** Catálogo de módulos: muda só com deploy, então fica em cache durante a sessão. */
export function useCatalog() {
  return useQuery({
    queryKey: ["automations", "catalog"],
    queryFn: () => api<{ modules: ModuleDef[] }>("/api/automations/catalog"),
    // Recarrega de tempos em tempos: módulos novos aparecem após uma publicação sem precisar recarregar a página.
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
    select: (d) => ({ modules: d.modules, map: new Map(d.modules.map((m) => [m.type, m])) }),
  });
}

export function useEditorOptions() {
  return useQuery({ queryKey: ["automations", "options"], queryFn: () => api<EditorOptions>("/api/automations/options"), staleTime: 30_000 });
}

export const INTENTS = [
  { value: "INTERESTED", label: "Interessado" },
  { value: "QUESTION", label: "Com dúvidas" },
  { value: "PRICE_OBJECTION", label: "Objeção de preço" },
  { value: "TRUST_OBJECTION", label: "Objeção de confiança" },
  { value: "THINKING", label: "Quer pensar" },
  { value: "READY_TO_BUY", label: "Quer comprar" },
  { value: "NOT_INTERESTED", label: "Sem interesse" },
  { value: "WANTS_HUMAN", label: "Pediu atendimento humano" },
];

/** Saídas do módulo para a configuração atual (espelha outputsFor da API). */
export function outputsFor(def: ModuleDef | undefined, config: Record<string, unknown>): OutputDef[] {
  if (!def) return [];
  const valueOf = (key: string) => config[key] ?? def.fields.find((f) => f.key === key)?.default;
  if (def.dynamicOutputs === "paths") {
    const raw = valueOf("paths");
    const paths = Array.isArray(raw) ? (raw as { id?: string; label?: string }[]) : [];
    return paths.filter((p) => typeof p?.id === "string").map((p) => ({ id: p.id!, label: p.label || p.id! }));
  }
  if (def.dynamicOutputs === "routes") {
    const raw = valueOf("routes");
    const routes = Array.isArray(raw) ? (raw as { id?: string; label?: string }[]) : [];
    return [
      ...routes.filter((r) => typeof r?.id === "string").map((r) => ({ id: r.id!, label: r.label?.trim() || "Caminho sem nome" })),
      { id: "other", label: "Outra mensagem" },
      { id: "no_reply", label: "Sem resposta" },
    ];
  }
  if (def.dynamicOutputs === "intents") {
    const raw = valueOf("intents");
    const chosen = Array.isArray(raw) ? (raw as string[]) : [];
    const outs = [...INTENTS.filter((i) => chosen.includes(i.value)).map((i) => ({ id: i.value, label: i.label })), { id: "OTHER", label: "Outra intenção" }];
    return def.type === "ai.intent" ? [...outs, { id: "no_reply", label: "Sem resposta" }] : outs;
  }
  return def.outputs;
}

/** Configuração inicial de um módulo novo: os valores padrão do catálogo. */
export function defaultConfig(def: ModuleDef): Record<string, unknown> {
  const cfg: Record<string, unknown> = {};
  for (const f of def.fields) if (f.default !== undefined) cfg[f.key] = structuredClone(f.default);
  return cfg;
}

export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
