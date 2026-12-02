import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { DropdownMenu } from "radix-ui";
import { Braces, Plus, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/primitives";
import { MediaPreview, UploadButton } from "../MediaLibraryPage";
import { ACCEPT, MEDIA_KIND_LABEL } from "../media";
import { AGENT_ROLE_LABEL, type EditorOptions, type FieldDef, type MediaAsset } from "../types";

export const inputCls =
  "w-full rounded-lg border bg-surface px-3 text-sm shadow-xs focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15 disabled:opacity-60";
const selectCls = cn(inputCls, "h-10");
const textareaCls = cn(inputCls, "min-h-20 py-2 leading-relaxed");

export interface FieldProps {
  field: FieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  options: EditorOptions | undefined;
  selfId: string;
  onMediaUploaded: (assets: MediaAsset[]) => void;
  id: string;
}

/** Botão {x}: insere uma variável ({{nome}}) onde está o cursor. */
function VariablePicker({ variables, onPick }: { variables: { key: string; label: string }[]; onPick: (key: string) => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted hover:bg-surface-muted hover:text-foreground" aria-label="Inserir variável">
          <Braces className="size-3.5" /> Variável
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="z-[60] max-h-72 min-w-56 overflow-y-auto rounded-xl border bg-surface p-1.5 shadow-xl">
          {variables.map((v) => (
            <DropdownMenu.Item key={v.key} onSelect={() => onPick(v.key)} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-surface-muted">
              {v.label}
              <code className="text-[11px] text-muted">{`{{${v.key}}}`}</code>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function MessageInput({ id, value, onChange, placeholder, variables, rows = 4 }: { id: string; value: string; onChange: (v: string) => void; placeholder?: string; variables: { key: string; label: string }[]; rows?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (key: string) => {
    const el = ref.current;
    const token = `{{${key}}}`;
    if (!el) return onChange(value + token);
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = value.slice(0, start) + token + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };
  return (
    <div className="rounded-lg border bg-surface focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/15">
      <textarea id={id} ref={ref} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="block w-full resize-y rounded-t-lg bg-transparent px-3 py-2 text-sm leading-relaxed outline-none" />
      <div className="flex items-center justify-between border-t px-2 py-1">
        <span className="text-[11px] text-muted">{value.length} caracteres</span>
        <VariablePicker variables={variables} onPick={insert} />
      </div>
    </div>
  );
}

function KeywordsInput({ id, value, onChange, placeholder }: { id: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const words = draft
      .split(/[,;\n]/)
      .map((w) => w.trim())
      .filter(Boolean);
    if (words.length) onChange([...new Set([...value, ...words])]);
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
  };
  return (
    <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border bg-surface px-2 py-1.5 focus-within:border-primary">
      {value.map((w) => (
        <span key={w} className="inline-flex items-center gap-1 rounded-md bg-surface-muted px-2 py-0.5 text-xs">
          {w}
          <button type="button" onClick={() => onChange(value.filter((x) => x !== w))} aria-label={`Remover ${w}`} className="text-muted hover:text-danger">
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input id={id} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} onBlur={add} placeholder={value.length ? "Adicionar outra e teclar Enter" : (placeholder ?? "Digite e tecle Enter")} className="min-w-24 flex-1 bg-transparent text-sm outline-none" />
    </div>
  );
}

const WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function MediaSelect({ id, value, onChange, options, kind, onUploaded }: { id: string; value: string; onChange: (v: string | undefined) => void; options: EditorOptions | undefined; kind?: MediaAsset["kind"]; onUploaded: (a: MediaAsset[]) => void }) {
  const list = (options?.media ?? []).filter((m) => !kind || m.kind === kind);
  const selected = list.find((m) => m.id === value) ?? options?.media.find((m) => m.id === value);
  return (
    <div className="space-y-2">
      <select id={id} className={selectCls} value={value} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">{list.length ? "Escolha um arquivo da biblioteca" : "Nenhum arquivo na biblioteca"}</option>
        {list.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
        {value && !selected && <option value={value}>Arquivo removido</option>}
      </select>
      {selected && <MediaPreview asset={selected} compact />}
      <UploadButton
        accept={kind ? ACCEPT[kind] : undefined}
        multiple={false}
        label={`Enviar ${kind ? MEDIA_KIND_LABEL[kind]!.toLowerCase() : "arquivo"}`}
        onDone={(assets) => {
          onUploaded(assets);
          if (assets[0]) onChange(assets[0].id);
        }}
      />
    </div>
  );
}

/**
 * Campo gerado a partir do catálogo.
 * Guarda o valor localmente e atualiza na mesma hora em que a pessoa digita: o valor do fluxo
 * só volta ao campo na renderização seguinte (estado do React Flow) e, sem esta cópia local,
 * o React reposicionaria o cursor no fim do texto a cada tecla.
 * Mudanças que vêm de fora (desfazer, refazer, trocar de nó) substituem a cópia local.
 */
export function FieldInput(props: FieldProps) {
  const { value, onChange } = props;
  const [local, setLocal] = useState<unknown>(value);
  const sent = useRef<string>(JSON.stringify(value ?? null));
  useEffect(() => {
    const incoming = JSON.stringify(value ?? null);
    if (incoming !== sent.current) {
      sent.current = incoming;
      setLocal(value);
    }
  }, [value]);
  return (
    <RawFieldInput
      {...props}
      value={local}
      onChange={(v) => {
        sent.current = JSON.stringify(v ?? null);
        setLocal(v);
        onChange(v);
      }}
    />
  );
}

/** Implementação dos campos por tipo. */

function RawFieldInput({ field: f, value, onChange, options, selfId, onMediaUploaded, id }: FieldProps) {
  const str = typeof value === "string" ? value : value == null ? "" : String(value);
  const list = Array.isArray(value) ? (value as unknown[]) : [];
  const variables = options?.variables ?? [];

  switch (f.type) {
    case "text":
      return <Input id={id} value={str} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value || undefined)} />;
    case "textarea":
      return <textarea id={id} rows={4} className={textareaCls} value={str} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} />;
    case "message":
      return <MessageInput id={id} value={str} onChange={onChange} placeholder={f.placeholder ?? "Escreva a mensagem. Use variáveis como {{primeiro_nome}}."} variables={variables} />;
    case "messageList": {
      const items = list.map((x) => (typeof x === "string" ? x : ""));
      return (
        <div className="space-y-2">
          {items.map((v, i) => (
            <div key={i} className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span>Versão {i + 1}</span>
                {items.length > 1 && (
                  <button type="button" className="hover:text-danger" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label={`Remover versão ${i + 1}`}>
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
              <MessageInput id={`${id}-${i}`} rows={3} value={v} onChange={(nv) => onChange(items.map((x, j) => (j === i ? nv : x)))} variables={variables} />
            </div>
          ))}
          <Button type="button" size="sm" variant="secondary" onClick={() => onChange([...items, ""])} disabled={items.length >= 10}>
            <Plus /> Adicionar versão
          </Button>
        </div>
      );
    }
    case "number":
      return (
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={f.min}
          max={f.max}
          value={str}
          placeholder={f.placeholder}
          onChange={(e) => {
            const raw = e.target.value;
            onChange(raw === "" ? undefined : Number(raw));
          }}
        />
      );
    case "boolean":
      return (
        <button
          id={id}
          type="button"
          role="switch"
          aria-checked={!!value}
          onClick={() => onChange(!value)}
          className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors", value ? "bg-primary" : "bg-slate-300 dark:bg-slate-600")}
        >
          <span className={cn("inline-block size-5 rounded-full bg-white shadow transition-transform", value ? "translate-x-5" : "translate-x-0.5")} />
        </button>
      );
    case "select":
      return (
        <select id={id} className={selectCls} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          {!f.required && f.default === undefined && <option value="">Selecione</option>}
          {f.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case "multiselect":
      return (
        <div className="flex flex-wrap gap-1.5">
          {f.options?.map((o) => {
            const on = list.includes(o.value);
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? list.filter((x) => x !== o.value) : [...list, o.value])}
                className={cn("rounded-full border px-2.5 py-1 text-xs transition-colors", on ? "border-primary bg-primary-soft text-primary" : "text-muted hover:text-foreground")}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      );
    case "media":
      return <MediaSelect id={id} value={str} onChange={onChange} options={options} kind={f.mediaKind} onUploaded={onMediaUploaded} />;
    case "mediaList": {
      const media = options?.media ?? [];
      return (
        <div className="space-y-2">
          {media.length ? (
            <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-1.5">
              {media.map((m) => {
                const on = list.includes(m.id);
                return (
                  <li key={m.id}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-surface-muted">
                      <input type="checkbox" className="accent-primary" checked={on} onChange={() => onChange(on ? list.filter((x) => x !== m.id) : [...list, m.id])} />
                      <span className="min-w-0 flex-1 truncate">{m.name}</span>
                      <span className="text-[11px] text-muted">{MEDIA_KIND_LABEL[m.kind]}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-xs text-muted">A biblioteca de mídia está vazia.</p>
          )}
          <UploadButton multiple label="Enviar material" onDone={(assets) => {
            onMediaUploaded(assets);
            onChange([...list, ...assets.map((a) => a.id)]);
          }} />
        </div>
      );
    }
    case "stage":
      return (
        <select id={id} className={selectCls} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">{f.required ? "Escolha a etapa" : "Qualquer etapa"}</option>
          {options?.stages.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      );
    case "tag":
      return (
        <select id={id} className={selectCls} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">{options?.tags.length ? (f.required ? "Escolha a etiqueta" : "Qualquer etiqueta") : "Nenhuma etiqueta criada no CRM"}</option>
          {options?.tags.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      );
    case "member":
      return (
        <select id={id} className={selectCls} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">{f.required ? "Escolha a pessoa" : "Qualquer pessoa / responsável atual"}</option>
          {options?.members.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      );
    case "agent": {
      const agents = (options?.agents ?? []).filter((a) => !f.agentRole || a.role === f.agentRole);
      const others = (options?.agents ?? []).filter((a) => f.agentRole && a.role !== f.agentRole);
      return (
        <select id={id} className={selectCls} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">{f.required ? "Escolha o agente" : "Padrão"}</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id} disabled={!a.isActive}>
              {a.name}
              {!a.isActive ? " (inativo)" : ""}
            </option>
          ))}
          {others.length > 0 && (
            <optgroup label="Outras funções">
              {others.map((a) => (
                <option key={a.id} value={a.id} disabled={!a.isActive}>
                  {a.name} · {AGENT_ROLE_LABEL[a.role] ?? a.role}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      );
    }
    case "automation":
      return (
        <select id={id} className={selectCls} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Escolha a automação</option>
          {options?.automations
            .filter((a) => a.id !== selfId)
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.published ? "" : " (nunca ativada)"}
              </option>
            ))}
        </select>
      );
    case "customField":
      return (
        <select id={id} className={selectCls} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">{options?.customFields.length ? "Escolha o campo" : "Nenhum campo personalizado criado"}</option>
          {options?.customFields.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>
      );
    case "keywords":
      return <KeywordsInput id={id} placeholder={f.placeholder} value={list.filter((x): x is string => typeof x === "string")} onChange={(v) => onChange(v)} />;
    case "time":
      return <Input id={id} type="time" value={str} onChange={(e) => onChange(e.target.value || undefined)} className="w-32" />;
    case "weekdays": {
      const days = list.filter((x): x is number => typeof x === "number");
      return (
        <div className="flex gap-1">
          {WEEKDAYS.map((d, i) => {
            const on = days.includes(i);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? days.filter((x) => x !== i) : [...days, i].sort())}
                className={cn("h-8 flex-1 rounded-md border text-xs font-medium", on ? "border-primary bg-primary-soft text-primary" : "text-muted hover:text-foreground")}
              >
                {d}
              </button>
            );
          })}
        </div>
      );
    }
    case "routes": {
      const routes = list as { id: string; label: string; keywords: string[] }[];
      const nextId = () => {
        for (let n = 1; n < 100; n++) if (!routes.some((r) => r.id === `r${n}`)) return `r${n}`;
        return `r${Date.now().toString(36)}`;
      };
      const update = (i: number, patch: Partial<{ label: string; keywords: string[] }>) => onChange(routes.map((r, j) => (j === i ? { ...r, ...patch } : r)));
      return (
        <div className="space-y-2">
          {routes.map((r, i) => (
            <div key={r.id} className="space-y-1.5 rounded-lg border bg-surface-muted/40 p-2">
              <div className="flex items-center gap-1.5">
                <span className="w-5 shrink-0 text-center text-[11px] font-semibold text-muted">{i + 1}</span>
                <Input value={r.label} aria-label="Nome do caminho" placeholder="Nome do caminho (ex.: Preço)" onChange={(e) => update(i, { label: e.target.value })} className="h-8 flex-1" />
                <Button type="button" variant="ghost" size="icon" className="size-7" disabled={routes.length <= 1} onClick={() => onChange(routes.filter((_, j) => j !== i))} aria-label={`Remover ${r.label}`}>
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
              <KeywordsInput id={`${id}-${r.id}`} placeholder="Palavras que ativam (Enter)" value={Array.isArray(r.keywords) ? r.keywords : []} onChange={(keywords) => update(i, { keywords })} />
            </div>
          ))}
          <Button type="button" size="sm" variant="secondary" disabled={routes.length >= 12} onClick={() => onChange([...routes, { id: nextId(), label: "", keywords: [] }])}>
            <Plus /> Adicionar caminho
          </Button>
        </div>
      );
    }
    case "paths": {
      const paths = list as { id: string; label: string; weight: number }[];
      const total = paths.reduce((n, p) => n + (Number(p.weight) || 0), 0);
      const nextId = () => {
        for (let c = 97; c < 123; c++) if (!paths.some((p) => p.id === String.fromCharCode(c))) return String.fromCharCode(c);
        return `p${paths.length + 1}`;
      };
      return (
        <div className="space-y-2">
          {paths.map((p, i) => (
            <div key={p.id} className="flex items-center gap-2">
              <Input value={p.label} aria-label="Nome do caminho" onChange={(e) => onChange(paths.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} className="h-9 flex-1" />
              <div className="relative w-20">
                <Input type="number" min={0} max={100} aria-label="Peso (%)" value={p.weight} onChange={(e) => onChange(paths.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)))} className="h-9 pr-6" />
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted">%</span>
              </div>
              <Button type="button" variant="ghost" size="icon" className="size-8" disabled={paths.length <= 2} onClick={() => onChange(paths.filter((_, j) => j !== i))} aria-label={`Remover ${p.label}`}>
                <Trash2 />
              </Button>
            </div>
          ))}
          <div className="flex items-center justify-between">
            <Button type="button" size="sm" variant="secondary" disabled={paths.length >= 6} onClick={() => onChange([...paths, { id: nextId(), label: `Caminho ${String.fromCharCode(65 + paths.length)}`, weight: 50 }])}>
              <Plus /> Caminho
            </Button>
            <span className="text-xs text-muted">{total === 100 ? "Total: 100%" : "Pesos proporcionais"}</span>
          </div>
        </div>
      );
    }
    default:
      return null;
  }
}
