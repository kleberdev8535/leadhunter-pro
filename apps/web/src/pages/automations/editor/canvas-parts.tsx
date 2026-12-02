import { memo, useEffect, useRef, useState } from "react";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, Position, type EdgeProps, type NodeProps } from "@xyflow/react";
import { AlertCircle, AlertTriangle, Check, ChevronDown, Clock, Copy, Loader2, SlidersHorizontal, Sparkles, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { iconFor, moduleColor } from "../module-ui";
import { outputsFor, type FieldDef } from "../types";
import { FieldInput } from "./fields";
import { fieldVisible, NODE_WIDTH, useEditor, valueOf, type ModuleNode } from "./flow";

/** Aparência do nó durante uma execução em destaque (animações em index.css). */
const RUN_LOOK = {
  done: { card: "flow-run-done", chip: "bg-emerald-500 text-white", label: "Concluído", Icon: Check },
  current: { card: "flow-run-current", chip: "bg-sky-500 text-white", label: "Executando", Icon: Loader2 },
  waiting: { card: "flow-run-waiting", chip: "bg-amber-500 text-black", label: "Aguardando o cliente", Icon: Clock },
  failed: { card: "flow-run-failed", chip: "bg-red-500 text-white", label: "Erro", Icon: AlertCircle },
} as const;

/** Campos mostrados direto no nó; o resto fica em "Mais opções". */
const VISIBLE_FIELDS = 4;
const HEADER_H = 40;

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.filter((x) => (typeof x === "string" ? x.trim() : x)).length);

const handleCls = "!size-3 !border-2 !border-[#1b1b1b]";

/** Nó do fluxo: cabeçalho colorido, configuração editável no próprio card e uma alça por saída. */
export const ModuleNodeCard = memo(function ModuleNodeCard({ id, data, selected }: NodeProps<ModuleNode>) {
  const { modules, options, issues, runState, runOn, order, selfId, actions } = useEditor();
  const [more, setMore] = useState(false);
  const def = modules.get(data.moduleType);
  const category = def?.category ?? "control";
  const color = moduleColor(data.moduleType, category);
  const Icon = iconFor(data.moduleType, category);
  const outputs = outputsFor(def, data.config);
  const serverIssues = issues.get(id) ?? [];
  const errors = serverIssues.filter((i) => i.severity === "error");
  const warnings = serverIssues.filter((i) => i.severity === "warning");
  const run = runState.get(id);
  const isTrigger = category === "trigger";
  const isEnd = data.moduleType === "control.end" || data.moduleType === "control.start_automation";
  const single = outputs.length === 1 && outputs[0]!.id === "out";

  const fields = def ? def.fields.filter((f) => fieldVisible(def, f, data.config)) : [];
  const shown = more ? fields : fields.slice(0, VISIBLE_FIELDS);
  const hidden = fields.length - VISIBLE_FIELDS;

  const renderField = (f: FieldDef) => {
    const fieldId = `n-${id}-${f.key}`;
    const value = data.config[f.key] ?? f.default;
    const missing = f.required && def && isEmpty(valueOf(def, data.config, f.key));
    const inline = f.type === "boolean";
    return (
      <div key={f.key} className={cn(inline ? "flex items-center justify-between gap-3" : "space-y-1", missing && "flow-field-missing")}>
        <div>
          <label htmlFor={fieldId} className="block text-[11px] font-medium text-neutral-300">
            {f.label}
            {f.required && <span className="text-red-400"> *</span>}
          </label>
          {inline && f.help && <p className="text-[11px] leading-snug text-neutral-400">{f.help}</p>}
        </div>
        <FieldInput id={fieldId} field={f} value={value} onChange={(v) => actions.setConfig(id, f.key, v)} options={options} selfId={selfId} onMediaUploaded={actions.mediaUploaded} />
        {missing ? <p className="text-[11px] text-red-400">Este campo é obrigatório</p> : !inline && f.help && <p className="text-[11px] leading-snug text-neutral-400">{f.help}</p>}
      </div>
    );
  };

  return (
    <div className={cn("group relative transition-opacity duration-500", runOn && !run && "opacity-45")} style={{ width: NODE_WIDTH }}>
      {/* Estado na execução em destaque */}
      {run && (
        <span key={run} className={cn("flow-run-chip absolute -top-7 left-1 flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold shadow-lg shadow-black/40", RUN_LOOK[run].chip)}>
          {(() => {
            const I = RUN_LOOK[run].Icon;
            return <I className={cn("size-3", run === "current" && "animate-spin")} strokeWidth={3} />;
          })()}
          {RUN_LOOK[run].label}
        </span>
      )}
      {/* Ações rápidas acima do card */}
      <div className={cn("nodrag absolute -top-8 right-1 flex items-center gap-1 transition-opacity", selected ? "opacity-100" : "opacity-0 group-hover:opacity-100")}>
        {!isTrigger && (
          <button type="button" onClick={() => actions.duplicate(id)} className="flow-node-tool" aria-label="Duplicar módulo" title="Duplicar (Ctrl+D)">
            <Copy className="size-3.5" />
          </button>
        )}
        <button type="button" onClick={() => actions.openDetails(id)} className="flow-node-tool" aria-label="Detalhes do módulo" title="Detalhes">
          <SlidersHorizontal className="size-3.5" />
        </button>
        <button type="button" onClick={() => actions.remove(id)} className="flow-node-tool hover:!text-red-400" aria-label="Excluir módulo" title="Excluir (Del)">
          <Trash2 className="size-3.5" />
        </button>
      </div>

      <div
        className={cn(
          "rounded-xl border bg-[#262626] shadow-lg shadow-black/40 transition-[box-shadow,border-color]",
          selected ? "border-white/70 shadow-black/60" : errors.length ? "border-red-500/70" : "border-[#3a3a3a]",
          run && RUN_LOOK[run].card,
        )}
      >
        {/* Cabeçalho: área para arrastar o nó */}
        <div className="relative flex items-center gap-2 rounded-t-[11px] px-3 text-white" style={{ height: HEADER_H, background: color }} onDoubleClick={() => actions.openDetails(id)}>
          <Icon className="size-4 shrink-0 opacity-90" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{data.label?.trim() || def?.label || "Módulo desconhecido"}</span>
          {def?.requiresAi && <Sparkles className="size-3.5 shrink-0 opacity-90" aria-label="Usa IA" />}
          {(errors.length > 0 || warnings.length > 0) && (
            <span title={(errors.length ? errors : warnings).map((i) => i.message).join("\n")} className="flex items-center">
              {errors.length ? <AlertCircle className="size-4 text-white" aria-label="Problemas" /> : <AlertTriangle className="size-4 text-amber-200" aria-label="Avisos" />}
            </span>
          )}
          <span className="rounded-md bg-black/25 px-1.5 py-px text-[11px] font-semibold tabular-nums">{order.get(id) ?? ""}</span>
        </div>

        {!isTrigger && <Handle type="target" position={Position.Left} style={{ top: HEADER_H / 2 }} className={cn(handleCls, "!bg-emerald-400")} />}
        {!isEnd && single && <Handle type="source" position={Position.Right} id="out" style={{ top: HEADER_H / 2, background: color }} className={handleCls} />}

        {/* Configuração editável no próprio nó (nodrag: digitar não arrasta o card) */}
        <div className="flow-node-body nodrag cursor-default space-y-3 px-3 py-3">
          {errors.length > 0 && (
            <ul className="space-y-1">
              {errors.slice(0, 3).map((i, k) => (
                <li key={k} className="flex gap-1.5 rounded-md bg-red-500/10 px-2 py-1 text-[11px] text-red-300">
                  <AlertCircle className="mt-px size-3 shrink-0" /> {i.message}
                </li>
              ))}
            </ul>
          )}
          {fields.length === 0 && <p className="text-xs text-neutral-400">{def?.description ?? "Sem configuração."}</p>}
          {shown.map(renderField)}
          {hidden > 0 && (
            <button type="button" onClick={() => setMore((m) => !m)} className="flex w-full items-center gap-1 border-t border-[#3a3a3a] pt-2 text-[11px] font-medium text-neutral-400 hover:text-white">
              <ChevronDown className={cn("size-3.5 transition-transform", more && "rotate-180")} />
              {more ? "Menos opções" : `Mais opções (${hidden})`}
            </button>
          )}
        </div>

        {!isEnd && !single && outputs.length > 0 && (
          <div className="border-t border-[#3a3a3a] py-1.5">
            {outputs.map((o) => (
              <div key={o.id} className="relative flex h-7 items-center justify-end pr-4">
                <span className="truncate rounded px-1.5 text-[11px] font-medium text-neutral-300">{o.label}</span>
                <Handle type="source" position={Position.Right} id={o.id} style={{ background: color }} className={handleCls} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

/**
 * Ligação entre dois módulos. Ao passar o mouse na linha (ou com ela selecionada) aparece
 * o botão "Remover ligação" no meio dela; um pequeno atraso deixa levar o mouse até o botão.
 */
export function DeletableEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style, selected, data }: EdgeProps) {
  const { actions } = useEditor();
  const [hover, setHover] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const show = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setHover(true);
  };
  const hide = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setHover(false), 300);
  };
  useEffect(() => () => void (hideTimer.current && clearTimeout(hideTimer.current)), []);
  const active = hover || selected;
  const runLook = (data as { run?: "done" | "active" } | undefined)?.run;
  const base = runLook === "active" ? "#38bdf8" : runLook === "done" ? "#34d399" : active ? "#ffffff" : "#8f8f8f";
  return (
    <>
      <g onMouseEnter={show} onMouseLeave={hide}>
        <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={24} style={{ stroke: base, strokeWidth: runLook || active ? 3 : 2.5, ...style }} />
        {runLook && (
          <>
            {/* Fluxo correndo pela linha e uma "bolinha" de luz indo até o próximo módulo */}
            <path d={path} fill="none" className={runLook === "active" ? "flow-edge-dash flow-edge-dash-fast" : "flow-edge-dash"} stroke={runLook === "active" ? "#e0f2fe" : "#d1fae5"} strokeWidth={2} pointerEvents="none" />
            <circle r={runLook === "active" ? 6 : 4} fill={runLook === "active" ? "#7dd3fc" : "#6ee7b7"} className="flow-edge-dot" pointerEvents="none">
              <animateMotion dur={runLook === "active" ? "1.1s" : "2.4s"} repeatCount="indefinite" path={path} />
            </circle>
          </>
        )}
      </g>
      {active && (
        <EdgeLabelRenderer>
          <div className="nodrag nopan pointer-events-auto absolute z-[1000]" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }} onMouseEnter={show} onMouseLeave={hide}>
            <button
              type="button"
              className="flex items-center gap-1 rounded-full border border-red-400/40 bg-red-600 py-1 pl-1.5 pr-2.5 text-[11px] font-semibold text-white shadow-lg shadow-black/50 hover:bg-red-500"
              onClick={() => actions.removeEdge(id)}
            >
              <X className="size-3" strokeWidth={3} /> Remover ligação
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
