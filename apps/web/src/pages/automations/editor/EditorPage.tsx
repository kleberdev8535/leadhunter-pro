import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type IsValidConnection,
} from "@xyflow/react";
import { Activity, AlertCircle, ArrowLeft, CheckCircle2, FlaskConical, History, LayoutGrid, Pause, Play, Plus, Redo2, Save, Settings2, ShieldCheck, Undo2, Users, X } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/auth/AuthProvider";
import { useRealtime } from "@/lib/realtime";
import { cn, formatDateTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge, Card, Kbd } from "@/components/ui/primitives";
import { ErrorBoundary, ErrorState } from "@/components/states";
import { moduleColor } from "../module-ui";
import { defaultConfig, outputsFor, RUN_STATUS_LABEL, RUN_STATUS_TONE, STATUS_LABEL, STATUS_TONE, useCatalog, useEditorOptions, type AutomationDetail, type GraphIssue, type RunDetail, type RunSummary } from "../types";
import { DeletableEdge, ModuleNodeCard } from "./canvas-parts";
import { ConfigPanel } from "./ConfigPanel";
import { HistorySheet, SettingsDialog, StartDialog, TestDialog, type MetaDraft } from "./EditorDialogs";
import { RunTimeline } from "../RunDrawer";
import { autoLayout, EditorContext, fromRF, newId, toRF, type EditorActions, type FlowEdgeRF, type ModuleNode, type RunNodeState } from "./flow";
import { DRAG_MIME, Palette } from "./Palette";

const nodeTypes = { module: ModuleNodeCard };
const edgeTypes = { deletable: DeletableEdge };
const defaultEdgeOptions = { type: "deletable" };

interface Snapshot {
  nodes: ModuleNode[];
  edges: FlowEdgeRF[];
}

export function EditorPage() {
  return (
    <ErrorBoundary>
      <ReactFlowProvider>
        <Editor />
      </ReactFlowProvider>
    </ErrorBoundary>
  );
}

function Editor() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me } = useAuth();
  const canManage = me?.role === "OWNER" || me?.role === "ADMIN";
  const rf = useReactFlow();
  const catalog = useCatalog();
  const options = useEditorOptions();
  const automation = useQuery({ queryKey: ["automations", "detail", id], queryFn: () => api<AutomationDetail>(`/api/automations/${id}`), refetchOnWindowFocus: false });

  const [nodes, setNodes, onNodesChange] = useNodesState<ModuleNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdgeRF>([]);
  const [meta, setMeta] = useState<MetaDraft | null>(null);
  const [issues, setIssues] = useState<GraphIssue[]>([]);
  const [saved, setSaved] = useState<string>("");
  const [dialog, setDialog] = useState<"test" | "settings" | "start" | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [runFocus, setRunFocus] = useState<string | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  /** "Ver execução": painel ao vivo que acompanha a execução mais recente. */
  const [live, setLive] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const loaded = useRef(false);
  const wrapper = useRef<HTMLDivElement>(null);

  // Estado atual em refs para o histórico de desfazer e os atalhos.
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  nodesRef.current = nodes;
  edgesRef.current = edges;
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const lastCoalesce = useRef<{ key: string; at: number } | null>(null);
  const [, setHistoryTick] = useState(0);

  const serialize = useCallback((n: ModuleNode[], e: FlowEdgeRF[], m: MetaDraft | null) => JSON.stringify({ g: fromRF(n, e), m }), []);

  useEffect(() => {
    if (loaded.current || !automation.data) return;
    loaded.current = true;
    const a = automation.data;
    const g = toRF(a.graph);
    const m = { name: a.name, description: a.description ?? "", settings: a.settings };
    setNodes(g.nodes);
    setEdges(g.edges);
    setMeta(m);
    setSaved(serialize(g.nodes, g.edges, m));
    requestAnimationFrame(() => void rf.fitView({ padding: 0.25, maxZoom: 1 }));
  }, [automation.data, rf, serialize, setEdges, setNodes]);

  const current = useMemo(() => serialize(nodes, edges, meta), [nodes, edges, meta, serialize]);
  const dirty = loaded.current && current !== saved;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // ── Desfazer / refazer ──
  const snapshot = useCallback((coalesceKey?: string) => {
    const now = Date.now();
    if (coalesceKey && lastCoalesce.current?.key === coalesceKey && now - lastCoalesce.current.at < 1500) {
      lastCoalesce.current.at = now;
      return;
    }
    lastCoalesce.current = coalesceKey ? { key: coalesceKey, at: now } : null;
    past.current.push({ nodes: nodesRef.current, edges: edgesRef.current });
    if (past.current.length > 100) past.current.shift();
    future.current = [];
    setHistoryTick((t) => t + 1);
  }, []);
  const restore = (from: React.RefObject<Snapshot[]>, to: React.RefObject<Snapshot[]>) => {
    const s = from.current.pop();
    if (!s) return;
    to.current.push({ nodes: nodesRef.current, edges: edgesRef.current });
    lastCoalesce.current = null;
    setNodes(s.nodes);
    setEdges(s.edges);
    setHistoryTick((t) => t + 1);
  };
  const undo = () => restore(past, future);
  const redo = () => restore(future, past);

  const modules = catalog.data?.map;
  const hasTrigger = nodes.some((n) => modules?.get(n.data.moduleType)?.category === "trigger");
  const selectedNodes = nodes.filter((n) => n.selected);
  const selected = selectedNodes.length === 1 ? selectedNodes[0]! : null;

  // ── Edição ──
  const addNode = (type: string, position?: { x: number; y: number }) => {
    const def = modules?.get(type);
    if (!def) return;
    if (def.category === "trigger" && hasTrigger) {
      toast.error("O fluxo já tem um gatilho. Exclua o atual para trocar.");
      return;
    }
    snapshot();
    const nodeId = newId();
    let pos = position;
    let link: FlowEdgeRF | null = null;
    if (!pos && selected) {
      const outs = outputsFor(modules?.get(selected.data.moduleType), selected.data.config);
      const used = new Set(edgesRef.current.filter((e) => e.source === selected.id).map((e) => e.sourceHandle ?? "out"));
      const free = def.category === "trigger" ? undefined : outs.find((o) => !used.has(o.id));
      const siblings = edgesRef.current.filter((e) => e.source === selected.id).length;
      pos = { x: selected.position.x + 360, y: selected.position.y + siblings * 260 };
      if (free) link = { id: newId("e"), source: selected.id, sourceHandle: free.id, target: nodeId, targetHandle: null };
    }
    if (!pos) {
      const box = wrapper.current?.getBoundingClientRect();
      pos = box ? rf.screenToFlowPosition({ x: box.left + box.width / 2 - 140, y: box.top + box.height / 2 - 100 }) : { x: 0, y: 0 };
    }
    const node: ModuleNode = { id: nodeId, type: "module", position: pos, selected: true, data: { moduleType: type, config: defaultConfig(def) } };
    setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), node]);
    if (link) setEdges((es) => [...es, link!]);
  };

  const onDrop = (e: DragEvent) => {
    const type = e.dataTransfer.getData(DRAG_MIME);
    if (!type) return;
    e.preventDefault();
    addNode(type, rf.screenToFlowPosition({ x: e.clientX - 40, y: e.clientY - 30 }));
  };

  const onConnect = (c: Connection) => {
    snapshot();
    const handle = c.sourceHandle ?? "out";
    setEdges((es) => [...es.filter((e) => !(e.source === c.source && (e.sourceHandle ?? "out") === handle)), { id: newId("e"), source: c.source, sourceHandle: handle, target: c.target, targetHandle: c.targetHandle ?? null }]);
  };
  const isValidConnection: IsValidConnection<FlowEdgeRF> = (c) => {
    if (c.source === c.target) return false;
    const target = nodesRef.current.find((n) => n.id === c.target);
    return !!target && modules?.get(target.data.moduleType)?.category !== "trigger";
  };

  const updateNode = (nodeId: string, patch: (d: ModuleNode["data"]) => ModuleNode["data"], coalesceKey: string) => {
    snapshot(coalesceKey);
    setNodes((ns) => ns.map((n) => (n.id === nodeId ? { ...n, data: patch(n.data) } : n)));
  };
  const setConfig = (nodeId: string, key: string, value: unknown) => {
    const node = nodesRef.current.find((n) => n.id === nodeId);
    if (!node) return;
    updateNode(
      nodeId,
      (d) => {
        const config = { ...d.config };
        if (value === undefined) delete config[key];
        else config[key] = value;
        return { ...d, config };
      },
      `${nodeId}:${key}`,
    );
    // Saídas que deixaram de existir (caminhos/intenções removidos) perdem a conexão.
    const def = modules?.get(node.data.moduleType);
    if (def?.dynamicOutputs) {
      const next = outputsFor(def, { ...node.data.config, [key]: value });
      const ids = new Set(next.map((o) => o.id));
      setEdges((es) => es.filter((e) => e.source !== nodeId || ids.has(e.sourceHandle ?? "out")));
    }
  };

  const removeNodes = (ids: Set<string>, edgeIds = new Set<string>()) => {
    if (!ids.size && !edgeIds.size) return;
    snapshot();
    setNodes((ns) => ns.filter((n) => !ids.has(n.id)));
    setEdges((es) => es.filter((e) => !edgeIds.has(e.id) && !ids.has(e.source) && !ids.has(e.target)));
    setDetailsId((d) => (d && ids.has(d) ? null : d));
  };
  const removeSelected = () =>
    removeNodes(new Set(nodesRef.current.filter((n) => n.selected).map((n) => n.id)), new Set(edgesRef.current.filter((e) => e.selected).map((e) => e.id)));
  const removeEdge = useCallback(
    (edgeId: string) => {
      snapshot();
      setEdges((es) => es.filter((e) => e.id !== edgeId));
    },
    [setEdges, snapshot],
  );

  const duplicateNodes = (ids: Set<string>) => {
    const chosen = nodesRef.current.filter((n) => ids.has(n.id) && modules?.get(n.data.moduleType)?.category !== "trigger");
    if (!chosen.length) return;
    snapshot();
    const map = new Map(chosen.map((n) => [n.id, newId()]));
    const copies: ModuleNode[] = chosen.map((n) => ({ ...n, id: map.get(n.id)!, selected: true, position: { x: n.position.x + 40, y: n.position.y + 80 }, data: structuredClone(n.data) }));
    const innerEdges = edgesRef.current.filter((e) => map.has(e.source) && map.has(e.target)).map((e) => ({ ...e, id: newId("e"), source: map.get(e.source)!, target: map.get(e.target)!, selected: false }));
    setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), ...copies]);
    setEdges((es) => [...es, ...innerEdges]);
  };
  const duplicateSelected = () => duplicateNodes(new Set(nodesRef.current.filter((n) => n.selected).map((n) => n.id)));

  const organize = () => {
    snapshot();
    setNodes((ns) => autoLayout(ns, edgesRef.current));
    requestAnimationFrame(() => void rf.fitView({ padding: 0.2, duration: 300, maxZoom: 1 }));
  };

  const focusNode = (nodeId: string) => {
    const n = nodesRef.current.find((x) => x.id === nodeId);
    if (!n) return;
    setNodes((ns) => ns.map((x) => ({ ...x, selected: x.id === nodeId })));
    void rf.setCenter(n.position.x + 140, n.position.y + 100, { zoom: 1, duration: 300 });
  };

  // ── Servidor ──
  const applyServer = (a: AutomationDetail) => {
    qc.setQueryData(["automations", "detail", id], a);
    void qc.invalidateQueries({ queryKey: ["automations", "list"] });
    void qc.invalidateQueries({ queryKey: ["automations", "options"] });
  };
  const validate = async (quiet = false) => {
    const r = await api<{ issues: GraphIssue[] }>(`/api/automations/${id}/validate`);
    setIssues(r.issues);
    if (!quiet) {
      const errors = r.issues.filter((i) => i.severity === "error").length;
      if (errors) toast.error(`${errors} ${errors === 1 ? "problema impede" : "problemas impedem"} a ativação. Veja os módulos marcados.`);
      else if (r.issues.length) toast.warning(`Fluxo válido, com ${r.issues.length} ${r.issues.length === 1 ? "aviso" : "avisos"}.`);
      else toast.success("Fluxo válido.");
    }
    return r.issues;
  };
  const save = useMutation({
    mutationFn: async () => {
      const snapshotJson = serialize(nodesRef.current, edgesRef.current, meta);
      const a = await api<AutomationDetail>(`/api/automations/${id}`, {
        method: "PUT",
        body: { name: meta!.name.trim(), description: meta!.description.trim() || null, graph: fromRF(nodesRef.current, edgesRef.current), settings: meta!.settings },
      });
      return { a, snapshotJson };
    },
    onSuccess: ({ a, snapshotJson }) => {
      setSaved(snapshotJson);
      applyServer(a);
      void validate(true).catch(() => undefined);
    },
    onError: (e) => toast.error(e.message),
  });
  const ensureSaved = async () => {
    if (dirty) await save.mutateAsync();
  };
  const handleFlowError = (e: unknown) => {
    if (e instanceof ApiError && e.code === "INVALID_FLOW") {
      setIssues((e.details as unknown as GraphIssue[]) ?? []);
      toast.error(e.message, { description: "Os módulos com problema estão marcados em vermelho." });
    } else toast.error((e as Error).message);
  };
  const activate = useMutation({
    mutationFn: async () => {
      await ensureSaved();
      return api<{ automation: AutomationDetail; warnings: GraphIssue[] }>(`/api/automations/${id}/activate`, { method: "POST" });
    },
    onSuccess: (r) => {
      applyServer(r.automation);
      setIssues(r.warnings);
      toast.success(`Versão ${r.automation.published?.version} publicada e ativa.`, { description: "Execuções em andamento continuam na versão em que começaram." });
    },
    onError: handleFlowError,
  });
  const pause = useMutation({
    mutationFn: () => api<AutomationDetail>(`/api/automations/${id}/pause`, { method: "POST" }),
    onSuccess: (a) => {
      applyServer(a);
      toast.success("Automação pausada. Nenhuma mensagem sai até reativar.");
    },
    onError: (e) => toast.error(e.message),
  });
  const test = useMutation({
    mutationFn: async (leadId: string) => {
      await ensureSaved();
      return api<{ runId: string }>(`/api/automations/${id}/test`, { method: "POST", body: { leadId } });
    },
    onSuccess: (r) => {
      setDialog(null);
      setRunFocus(r.runId);
      setDetailsId(null);
      setLive(true);
      toast.success("Teste iniciado. Acompanhe ao vivo no canvas.");
    },
    onError: handleFlowError,
  });
  const start = useMutation({
    mutationFn: (leadIds: string[]) => api<{ started: number; skipped: { leadId: string; reason?: string }[] }>(`/api/automations/${id}/start`, { method: "POST", body: { leadIds } }),
    onSuccess: (r) => {
      setDialog(null);
      toast.success(`${r.started} ${r.started === 1 ? "lead iniciado" : "leads iniciados"}.`, { description: r.skipped.length ? `${r.skipped.length} pulados (já em outra automação ou já passaram por esta).` : undefined });
    },
    onError: (e) => toast.error(e.message),
  });

  // ── Execução destacada no canvas ──
  const run = useQuery({
    queryKey: ["automations", "run", runFocus],
    queryFn: () => api<RunDetail>(`/api/automations/runs/${runFocus}`),
    enabled: !!runFocus,
    refetchInterval: (q) => (["RUNNING", "WAITING"].includes(q.state.data?.status ?? "") ? (live ? 2000 : 4000) : false),
  });
  const runActive = (s?: string) => s === "RUNNING" || s === "WAITING";
  // Ao vivo: segue a execução mais recente (troca quando a atual termina e outra começa).
  const latest = useQuery({
    queryKey: ["automations", "runs", "latest", id],
    queryFn: () => api<RunSummary[]>(`/api/automations/runs?automationId=${id}&includeTests=true&limit=1`),
    enabled: live,
    refetchInterval: live ? 4000 : false,
  });
  const follow = useRef({ live, runFocus, status: run.data?.status });
  follow.current = { live, runFocus, status: run.data?.status };
  const followRun = useCallback((runId: string) => {
    const f = follow.current;
    if (!f.live || runId === f.runFocus) return;
    if (f.runFocus && runActive(f.status)) return; // não troca no meio de uma execução em andamento
    setRunFocus(runId);
  }, []);
  useEffect(() => {
    const newest = latest.data?.[0];
    if (newest) followRun(newest.id);
  }, [latest.data, followRun]);
  useRealtime({
    "automation:run_updated": (p: { automationId: string; runId: string }) => {
      if (p.automationId !== id) return;
      void qc.invalidateQueries({ queryKey: ["automations", "runs"] });
      void qc.invalidateQueries({ queryKey: ["automations", "run", p.runId] });
      followRun(p.runId);
    },
  });
  const openLive = () => {
    setDetailsId(null);
    setHistoryOpen(false);
    setLive(true);
    void latest.refetch();
  };
  // Ao vivo: o canvas acompanha o módulo em execução.
  const currentNode = live && runActive(run.data?.status) ? run.data?.currentNodeId : null;
  useEffect(() => {
    if (!currentNode) return;
    const n = nodesRef.current.find((x) => x.id === currentNode);
    if (!n) return;
    const w = n.measured?.width ?? 280;
    const h = n.measured?.height ?? 200;
    void rf.setCenter(n.position.x + w / 2, n.position.y + h / 2, { zoom: Math.max(rf.getZoom(), 0.8), duration: 700 });
  }, [currentNode, rf]);
  const runState = useMemo(() => {
    const m = new Map<string, RunNodeState>();
    const r = runFocus ? run.data : undefined;
    if (!r) return m;
    for (const s of r.steps) m.set(s.nodeId, s.status === "FAILED" ? "failed" : "done");
    if (r.currentNodeId && (r.status === "RUNNING" || r.status === "WAITING")) m.set(r.currentNodeId, r.status === "WAITING" ? "waiting" : "current");
    if (r.currentNodeId && r.status === "FAILED") m.set(r.currentNodeId, "failed");
    return m;
  }, [run.data, runFocus]);
  const runEdges = useMemo(() => {
    if (!runFocus || !run.data) return edges;
    const r = run.data;
    // Ordem dos módulos visitados (sem repetir o mesmo módulo seguido) e o atual, se ainda rodando.
    const visited: string[] = [];
    for (const s of r.steps) if (s.nodeId && s.nodeId !== "-" && visited.at(-1) !== s.nodeId) visited.push(s.nodeId);
    if (r.currentNodeId && runActive(r.status) && visited.at(-1) !== r.currentNodeId) visited.push(r.currentNodeId);
    const pairs = new Set(visited.slice(1).map((n, i) => `${visited[i]}>${n}`));
    const into = runActive(r.status) && r.currentNodeId && visited.length > 1 ? `${visited.at(-2)}>${r.currentNodeId}` : null;
    return edges.map((e) => {
      const key = `${e.source}>${e.target}`;
      if (key === into) return { ...e, data: { ...e.data, run: "active" }, zIndex: 2 };
      if (pairs.has(key)) return { ...e, data: { ...e.data, run: "done" }, zIndex: 1 };
      return e;
    });
  }, [edges, run.data, runFocus]);

  const issueMap = useMemo(() => {
    const m = new Map<string, GraphIssue[]>();
    for (const i of issues) if (i.nodeId) m.set(i.nodeId, [...(m.get(i.nodeId) ?? []), i]);
    return m;
  }, [issues]);
  const generalIssues = issues.filter((i) => !i.nodeId);
  // Ações estáveis para os nós: a referência não muda, a implementação mais recente fica no ref.
  const impl = useRef<EditorActions | null>(null);
  impl.current = {
    removeEdge,
    setConfig,
    setLabel: (nodeId, label) => updateNode(nodeId, (d) => ({ ...d, label }), `${nodeId}:label`),
    duplicate: (nodeId) => duplicateNodes(new Set([nodeId])),
    remove: (nodeId) => removeNodes(new Set([nodeId])),
    openDetails: (nodeId) => {
      setNodes((ns) => ns.map((n) => (!!n.selected !== (n.id === nodeId) ? { ...n, selected: n.id === nodeId } : n)));
      setDetailsId(nodeId);
    },
    mediaUploaded: (assets) => {
      if (assets.length) void qc.invalidateQueries({ queryKey: ["automations", "options"] });
    },
  };
  const actions = useMemo<EditorActions>(
    () => ({
      removeEdge: (...a) => impl.current!.removeEdge(...a),
      setConfig: (...a) => impl.current!.setConfig(...a),
      setLabel: (...a) => impl.current!.setLabel(...a),
      duplicate: (...a) => impl.current!.duplicate(...a),
      remove: (...a) => impl.current!.remove(...a),
      openDetails: (...a) => impl.current!.openDetails(...a),
      mediaUploaded: (...a) => impl.current!.mediaUploaded(...a),
    }),
    [],
  );
  const orderKey = nodes.map((n) => n.id).join(",");
  const order = useMemo(() => new Map(orderKey.split(",").map((nid, i) => [nid, i + 1])), [orderKey]);
  const ctx = useMemo(() => ({ modules: modules ?? new Map(), options: options.data, issues: issueMap, runState, runOn: !!(runFocus && run.data), order, selfId: id, actions }), [modules, options.data, issueMap, runState, runFocus, run.data, order, id, actions]);

  // ── Atalhos ──
  const keys = useRef({ save: () => {}, undo, redo, duplicateSelected, removeSelected });
  keys.current = { save: () => meta && dirty && save.mutate(), undo, redo, duplicateSelected, removeSelected };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.isContentEditable;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        keys.current.save();
        return;
      }
      if (typing || document.querySelector("[role=dialog]")) return;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) keys.current.redo();
        else keys.current.undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        keys.current.redo();
      } else if (mod && e.key.toLowerCase() === "d") {
        e.preventDefault();
        keys.current.duplicateSelected();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        keys.current.removeSelected();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (automation.isError) return <ErrorState message={automation.error.message} onRetry={() => void automation.refetch()} />;
  const a = automation.data;
  const status = a?.status ?? "DRAFT";
  const isManual = nodes.some((n) => n.data.moduleType === "trigger.manual");
  const errorCount = issues.filter((i) => i.severity === "error").length;
  const detailsNode = detailsId ? (nodes.find((n) => n.id === detailsId) ?? null) : null;
  const detailsDef = detailsNode ? modules?.get(detailsNode.data.moduleType) : undefined;

  return (
    <EditorContext.Provider value={ctx}>
      {/* Celular e tablet: o canvas precisa de tela grande. */}
      <div className="min-h-dvh space-y-4 bg-background p-4 lg:hidden">
        <Button asChild variant="ghost" size="sm">
          <Link to="/automacoes">
            <ArrowLeft /> Automações
          </Link>
        </Button>
        <Card className="space-y-3 p-4">
          <div className="flex items-center gap-2">
            <h1 className="font-semibold">{a?.name}</h1>
            <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
          </div>
          <p className="text-sm text-muted">O editor visual funciona em telas a partir de 1024 px. Aqui você pode acompanhar as execuções e pausar ou ativar a automação.</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="secondary" size="sm">
              <Link to={`/automacoes/execucoes?automacao=${id}`}>Ver execuções</Link>
            </Button>
            {canManage && status === "ACTIVE" && (
              <Button size="sm" variant="secondary" loading={pause.isPending} onClick={() => pause.mutate()}>
                <Pause /> Pausar
              </Button>
            )}
            {canManage && status !== "ACTIVE" && a?.published && (
              <Button size="sm" loading={activate.isPending} onClick={() => activate.mutate()}>
                <Play /> Ativar
              </Button>
            )}
          </div>
        </Card>
      </div>

      <div className="dark flow-theme hidden h-dvh flex-col bg-background text-foreground lg:flex">
        {/* Barra superior */}
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-[#2e2e2e] bg-[#161616] px-3">
          <button
            type="button"
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-neutral-300 transition-colors hover:bg-white/5 hover:text-white"
            aria-label="Voltar para automações"
            onClick={() => {
              if (!dirty || window.confirm("Há alterações não salvas. Sair mesmo assim?")) navigate("/automacoes");
            }}
          >
            <ArrowLeft className="size-4" /> Automações
          </button>
          <span className="h-6 w-px bg-[#2e2e2e]" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <button type="button" className="truncate text-[15px] font-semibold uppercase tracking-wide hover:text-primary" onClick={() => setDialog("settings")} title="Editar nome e configurações">
                {meta?.name ?? a?.name ?? "Carregando…"}
              </button>
              <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
            </div>
            <p className="truncate text-[11px] text-muted">
              {a?.published ? `Versão ${a.published.version} publicada em ${formatDateTime(a.published.createdAt)}` : "Nunca publicada"}
              {dirty ? " · alterações não salvas" : a?.hasUnpublishedChanges && a.published ? " · rascunho com alterações não publicadas" : ""}
            </p>
          </div>

          <div className="ml-auto flex items-center gap-1">
            <Button variant="ghost" size="icon" onClick={undo} disabled={!past.current.length} aria-label="Desfazer (Ctrl+Z)" title="Desfazer (Ctrl+Z)">
              <Undo2 />
            </Button>
            <Button variant="ghost" size="icon" onClick={redo} disabled={!future.current.length} aria-label="Refazer (Ctrl+Shift+Z)" title="Refazer (Ctrl+Shift+Z)">
              <Redo2 />
            </Button>
            <Button variant="ghost" size="icon" onClick={organize} disabled={!nodes.length} aria-label="Organizar automaticamente" title="Organizar automaticamente">
              <LayoutGrid />
            </Button>
            <span className="mx-1 h-6 w-px bg-[#2e2e2e]" />
            <Button variant="ghost" size="sm" onClick={() => void ensureSaved().then(() => validate()).catch(handleFlowError)}>
              <ShieldCheck /> Validar
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => (live ? (setLive(false), setRunFocus(null)) : openLive())}
              className={cn(live && "bg-sky-500/15 text-sky-300 hover:bg-sky-500/20 hover:text-sky-200")}
              title="Acompanhar a execução em tempo real no canvas"
            >
              {live ? <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-sky-400 opacity-75" /><span className="relative inline-flex size-2 rounded-full bg-sky-400" /></span> : <Activity />}
              Ver execução
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setHistoryOpen(true)}>
              <History /> Histórico
            </Button>
            <Button variant="ghost" size="icon" onClick={() => setDialog("settings")} aria-label="Configurações da automação" title="Configurações">
              <Settings2 />
            </Button>
            {canManage && (
              <Button variant="secondary" size="sm" onClick={() => setDialog("test")}>
                <FlaskConical /> Testar
              </Button>
            )}
            {canManage && isManual && status === "ACTIVE" && (
              <Button variant="secondary" size="sm" onClick={() => setDialog("start")}>
                <Users /> Iniciar para leads
              </Button>
            )}
            {canManage &&
              (status === "ACTIVE" && !dirty && !a?.hasUnpublishedChanges ? (
                <Button size="sm" variant="secondary" loading={pause.isPending} onClick={() => pause.mutate()}>
                  <Pause /> Pausar
                </Button>
              ) : (
                <Button size="sm" variant="secondary" loading={activate.isPending} onClick={() => activate.mutate()}>
                  <Play /> {status === "ACTIVE" ? "Publicar alterações" : "Ativar"}
                </Button>
              ))}
            <Button
              size="sm"
              loading={save.isPending}
              disabled={!dirty}
              onClick={() => save.mutate()}
              title="Salvar (Ctrl+S)"
              className="ml-1 h-9 bg-emerald-600 px-5 text-white shadow-md shadow-emerald-900/40 hover:bg-emerald-500 disabled:bg-emerald-900/60 disabled:text-emerald-200/70"
            >
              <Save /> {dirty ? "Salvar" : "Salvo"}
            </Button>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1">
          <div
            ref={wrapper}
            className="relative min-w-0 flex-1"
            onDragOver={(e) => e.dataTransfer.types.includes(DRAG_MIME) && e.preventDefault()}
            onDrop={(e) => {
              onDrop(e);
              setPaletteOpen(false);
            }}
          >
            <ReactFlow<ModuleNode, FlowEdgeRF>
              nodes={nodes}
              edges={runEdges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultEdgeOptions={defaultEdgeOptions}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              onNodeDragStart={() => snapshot()}
              onPaneClick={() => setPaletteOpen(false)}
              deleteKeyCode={null}
              minZoom={0.15}
              maxZoom={1.75}
              snapToGrid
              snapGrid={[10, 10]}
              proOptions={{ hideAttribution: true }}
              className="automation-canvas"
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="#3a3a3a" />
              <Controls showInteractive={false} position="bottom-left" />
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                nodeColor={(n) => {
                  const t = (n as ModuleNode).data.moduleType;
                  return moduleColor(t, modules?.get(t)?.category ?? "control");
                }}
                nodeBorderRadius={6}
              />

              {!paletteOpen && (
                <Panel position="top-left">
                  <button
                    type="button"
                    onClick={() => setPaletteOpen(true)}
                    className="flex h-11 items-center gap-2 rounded-xl bg-emerald-600 pl-3 pr-4 text-sm font-semibold text-white shadow-lg shadow-black/50 transition-colors hover:bg-emerald-500"
                    title="Adicionar módulo"
                  >
                    <span className="flex size-6 items-center justify-center rounded-md bg-white/20">
                      <Plus className="size-4" strokeWidth={2.75} />
                    </span>
                    Adicionar módulo
                  </button>
                </Panel>
              )}

              {nodes.length === 0 && loaded.current && (
                <Panel position="top-center" className="!top-1/3">
                  <div className="max-w-sm rounded-xl border border-[#2e2e2e] bg-[#1b1b1b] p-6 text-center shadow-2xl shadow-black/50">
                    <p className="text-sm font-semibold">Comece pelo gatilho</p>
                    <p className="mt-1 text-xs text-muted">O gatilho define quando o lead entra no fluxo. Depois adicione mensagens, esperas, agentes de IA e ações de CRM.</p>
                    <Button size="sm" className="mt-4 bg-emerald-600 text-white hover:bg-emerald-500" onClick={() => setPaletteOpen(true)}>
                      <Plus /> Adicionar gatilho
                    </Button>
                  </div>
                </Panel>
              )}

              {(errorCount > 0 || generalIssues.length > 0) && (
                <Panel position="top-right">
                  <div className="max-w-sm rounded-lg border border-red-500/40 bg-[#1b1b1b] p-3 text-xs shadow-lg shadow-black/40">
                    <p className="flex items-center gap-1.5 font-medium text-red-400">
                      <AlertCircle className="size-3.5" /> {errorCount ? `${errorCount} ${errorCount === 1 ? "problema" : "problemas"} para corrigir` : "Avisos do fluxo"}
                    </p>
                    {generalIssues.length > 0 && (
                      <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-muted">
                        {generalIssues.map((i, k) => (
                          <li key={k}>{i.message}</li>
                        ))}
                      </ul>
                    )}
                    {issueMap.size > 0 && <p className="mt-1.5 text-muted">Os módulos com problema estão marcados em vermelho.</p>}
                  </div>
                </Panel>
              )}
              {issues.length > 0 && errorCount === 0 && generalIssues.length === 0 && (
                <Panel position="top-right">
                  <p className="flex items-center gap-1.5 rounded-lg border border-[#2e2e2e] bg-[#1b1b1b] px-3 py-2 text-xs shadow-lg shadow-black/40">
                    <CheckCircle2 className="size-3.5 text-emerald-400" /> Sem erros · {issues.length} {issues.length === 1 ? "aviso" : "avisos"} nos módulos
                  </p>
                </Panel>
              )}

              {runFocus && run.data && (
                <Panel position="top-center">
                  <div className="flex items-center gap-2 rounded-full border border-[#2e2e2e] bg-[#1b1b1b] py-1 pl-3 pr-1 text-xs shadow-lg shadow-black/40">
                    <span className={cn("size-2 rounded-full", run.data.status === "FAILED" ? "bg-red-500" : run.data.status === "COMPLETED" ? "bg-emerald-400" : "animate-pulse bg-sky-400")} />
                    Mostrando a execução de {run.data.lead.contactName || run.data.lead.companyName}
                    {run.data.version.number !== a?.published?.version && ` (versão ${run.data.version.number})`}
                    <Button variant="ghost" size="icon" className="size-6" onClick={() => setRunFocus(null)} aria-label="Parar de destacar a execução">
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </Panel>
              )}

              <Panel position="bottom-center" className="!mb-3">
                <p className="flex items-center gap-2 rounded-full border border-[#2e2e2e] bg-[#1b1b1b]/90 px-3 py-1 text-[11px] text-muted shadow-sm backdrop-blur">
                  <Kbd>Ctrl S</Kbd> salvar <Kbd>Ctrl Z</Kbd> desfazer <Kbd>Ctrl D</Kbd> duplicar <Kbd>Del</Kbd> excluir
                </p>
              </Panel>
            </ReactFlow>

            {paletteOpen && catalog.data && (
              <Palette
                modules={catalog.data.modules}
                hasTrigger={hasTrigger}
                aiConfigured={!!options.data?.aiConfigured}
                onAdd={(t) => {
                  addNode(t);
                  setPaletteOpen(false);
                }}
                onClose={() => setPaletteOpen(false)}
              />
            )}
          </div>

          {live && !detailsNode && (
            <aside className="absolute inset-y-0 right-0 z-20 flex w-[380px] flex-col border-l border-[#2e2e2e] bg-[#1b1b1b] shadow-2xl shadow-black/60">
              <div className="flex items-center gap-2 border-b border-[#2e2e2e] px-4 py-3">
                <span className="relative flex size-2.5">
                  {runActive(run.data?.status) && <span className="absolute inline-flex size-full animate-ping rounded-full bg-sky-400 opacity-75" />}
                  <span className={cn("relative inline-flex size-2.5 rounded-full", runActive(run.data?.status) ? "bg-sky-400" : run.data?.status === "FAILED" ? "bg-red-500" : run.data ? "bg-emerald-400" : "bg-neutral-500")} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">Execução ao vivo</p>
                  <p className="truncate text-[11px] text-muted">{run.data ? `${run.data.lead.contactName || run.data.lead.companyName}${run.data.isTest ? " · teste" : ""}` : "Aguardando uma execução começar"}</p>
                </div>
                {run.data && <Badge tone={RUN_STATUS_TONE[run.data.status]}>{RUN_STATUS_LABEL[run.data.status]}</Badge>}
                <Button variant="ghost" size="icon" className="size-8" onClick={() => (setLive(false), setRunFocus(null))} aria-label="Fechar execução ao vivo">
                  <X />
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {runFocus ? (
                  <RunTimeline runId={runFocus} onFocusNode={focusNode} />
                ) : (
                  <div className="space-y-2 p-6 text-center">
                    <Activity className="mx-auto size-6 text-muted" />
                    <p className="text-sm font-medium">Nenhuma execução ainda</p>
                    <p className="text-xs text-muted">Clique em Testar ou mande a mensagem do gatilho pelo WhatsApp. A execução aparece aqui sozinha, em tempo real.</p>
                  </div>
                )}
              </div>
              <div className="border-t border-[#2e2e2e] p-3">
                <Button variant="ghost" size="sm" className="w-full" onClick={() => setHistoryOpen(true)}>
                  <History /> Ver todas as execuções
                </Button>
              </div>
            </aside>
          )}

          {detailsNode && detailsDef && (
            <ConfigPanel
              className="absolute inset-y-0 right-0 z-20 shadow-2xl shadow-black/60"
              node={detailsNode}
              def={detailsDef}
              options={options.data}
              issues={issueMap.get(detailsNode.id) ?? []}
              selfId={id}
              connectedOutputs={new Set(edges.filter((e) => e.source === detailsNode.id).map((e) => e.sourceHandle ?? "out"))}
              onConfig={(key, value) => setConfig(detailsNode.id, key, value)}
              onLabel={(label) => actions.setLabel(detailsNode.id, label)}
              onDelete={() => actions.remove(detailsNode.id)}
              onDuplicate={() => actions.duplicate(detailsNode.id)}
              onClose={() => setDetailsId(null)}
              onMediaUploaded={actions.mediaUploaded}
            />
          )}
        </div>
      </div>

      <TestDialog open={dialog === "test"} onOpenChange={(o) => setDialog(o ? "test" : null)} onRun={(leadId) => test.mutate(leadId)} loading={test.isPending || save.isPending} whatsappConnected={!!options.data?.whatsappConnected} />
      <StartDialog open={dialog === "start"} onOpenChange={(o) => setDialog(o ? "start" : null)} onStart={(ids) => start.mutate(ids)} loading={start.isPending} />
      {meta && <SettingsDialog open={dialog === "settings"} onOpenChange={(o) => setDialog(o ? "settings" : null)} value={meta} onApply={setMeta} />}
      <HistorySheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        automationId={id}
        runId={runFocus}
        onSelectRun={setRunFocus}
        onFocusNode={(nodeId) => {
          setHistoryOpen(false);
          focusNode(nodeId);
        }}
      />
    </EditorContext.Provider>
  );
}
