import { AlertCircle, AlertTriangle, Copy, Sparkles, Trash2, X } from "lucide-react";
import { Link } from "react-router";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/primitives";
import { CATEGORY_LABEL, iconFor, moduleColor } from "../module-ui";
import { outputsFor, type EditorOptions, type GraphIssue, type MediaAsset, type ModuleDef } from "../types";
import { FieldInput } from "./fields";
import { fieldVisible, localIssues, type ModuleNode } from "./flow";

interface Props {
  node: ModuleNode | null;
  def: ModuleDef | undefined;
  options: EditorOptions | undefined;
  issues: GraphIssue[];
  selfId: string;
  connectedOutputs: Set<string>;
  onConfig: (key: string, value: unknown) => void;
  onLabel: (label: string) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onClose: () => void;
  onMediaUploaded: (assets: MediaAsset[]) => void;
  className?: string;
}

export function ConfigPanel({ node, def, options, issues, selfId, connectedOutputs, onConfig, onLabel, onDelete, onDuplicate, onClose, onMediaUploaded, className }: Props) {
  if (!node || !def) return null;

  const config = node.data.config;
  const Icon = iconFor(def.type, def.category);
  const local = localIssues(def, config);
  const outputs = outputsFor(def, config);
  const showOutputs = !["control.end", "control.start_automation"].includes(def.type);

  return (
    <aside className={cn("flex w-[360px] shrink-0 flex-col border-l border-[#2e2e2e] bg-[#1b1b1b]", className)}>
      <div className="flex items-start gap-3 border-b p-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg text-white" style={{ background: moduleColor(def.type, def.category) }}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">{CATEGORY_LABEL[def.category]}</p>
          <p className="font-semibold leading-tight">{def.label}</p>
          <p className="mt-0.5 text-xs text-muted">{def.description}</p>
        </div>
        <Button variant="ghost" size="icon" className="size-8" onClick={onClose} aria-label="Fechar configuração">
          <X />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {def.requiresAi && !options?.aiConfigured && (
          <p className="flex gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs">
            <Sparkles className="size-4 shrink-0 text-warning" />
            <span>
              Este módulo usa IA. Cadastre a chave em{" "}
              <Link to="/configuracoes" className="font-medium text-primary hover:underline">
                Configurações
              </Link>{" "}
              para poder ativar o fluxo.
            </span>
          </p>
        )}

        {(issues.length > 0 || local.length > 0) && (
          <ul className="space-y-1.5">
            {(issues.length ? issues.map((i) => ({ severity: i.severity, message: i.message })) : local.map((m) => ({ severity: "error" as const, message: m }))).map((i, k) => (
              <li key={k} className={cn("flex gap-2 rounded-lg px-3 py-2 text-xs", i.severity === "error" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning")}>
                {i.severity === "error" ? <AlertCircle className="mt-px size-3.5 shrink-0" /> : <AlertTriangle className="mt-px size-3.5 shrink-0" />}
                {i.message}
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="node-label">Nome do módulo no fluxo</Label>
          <LabelInput key={node.id} value={node.data.label ?? ""} placeholder={def.label} onChange={onLabel} />
        </div>

        {def.fields.filter((f) => fieldVisible(def, f, config)).map((f) => {
          const id = `f-${node.id}-${f.key}`;
          const value = config[f.key] ?? f.default;
          const inline = f.type === "boolean";
          return (
            <div key={f.key} className={cn(inline ? "flex items-start justify-between gap-4" : "space-y-1.5")}>
              <div className={cn(inline && "pt-0.5")}>
                <Label htmlFor={id}>
                  {f.label}
                  {f.required && <span className="text-danger"> *</span>}
                </Label>
                {inline && f.help && <p className="mt-0.5 text-xs text-muted">{f.help}</p>}
              </div>
              <FieldInput id={id} field={f} value={value} onChange={(v) => onConfig(f.key, v)} options={options} selfId={selfId} onMediaUploaded={onMediaUploaded} />
              {!inline && f.help && <p className="text-xs text-muted">{f.help}</p>}
            </div>
          );
        })}

        {showOutputs && outputs.length > 0 && !(outputs.length === 1 && outputs[0]!.id === "out") && (
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Saídas</p>
            <ul className="space-y-1 text-xs">
              {outputs.map((o) => (
                <li key={o.id} className="flex items-center justify-between rounded-md bg-surface-muted/60 px-2.5 py-1.5">
                  {o.label}
                  <span className={connectedOutputs.has(o.id) ? "text-success" : "text-muted"}>{connectedOutputs.has(o.id) ? "conectada" : "sem conexão"}</span>
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-muted">Uma saída sem conexão encerra a execução quando o lead seguir por ela.</p>
          </div>
        )}
      </div>

      <div className="flex gap-2 border-t p-3">
        <Button variant="secondary" size="sm" onClick={onDuplicate} disabled={def.category === "trigger"} className="flex-1">
          <Copy /> Duplicar
        </Button>
        <Button variant="ghost" size="sm" onClick={onDelete} className="flex-1 text-danger hover:bg-danger/10 hover:text-danger">
          <Trash2 /> Excluir
        </Button>
      </div>
    </aside>
  );
}

/** Nome do módulo com cópia local, para o cursor não pular para o fim ao editar no meio do texto. */
function LabelInput({ value, placeholder, onChange }: { value: string; placeholder: string; onChange: (v: string) => void }) {
  const [local, setLocal] = useState(value);
  const sent = useRef(value);
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value;
      setLocal(value);
    }
  }, [value]);
  return (
    <Input
      id="node-label"
      value={local}
      placeholder={placeholder}
      maxLength={80}
      onChange={(e) => {
        sent.current = e.target.value;
        setLocal(e.target.value);
        onChange(e.target.value);
      }}
    />
  );
}
