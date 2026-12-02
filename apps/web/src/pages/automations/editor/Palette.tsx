import { useMemo, useState } from "react";
import { Search, Sparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/primitives";
import { CATEGORY_LABEL, CATEGORY_ORDER, iconFor, moduleColor } from "../module-ui";
import type { ModuleDef } from "../types";

export const DRAG_MIME = "application/x-leadhunter-module";

/** Paleta de módulos: arraste para o canvas ou clique para adicionar depois do módulo selecionado. */
export function Palette({ modules, hasTrigger, aiConfigured, onAdd, onClose }: { modules: ModuleDef[]; hasTrigger: boolean; aiConfigured: boolean; onAdd: (type: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const t = q.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    const match = (m: ModuleDef) => !t || `${m.label} ${m.description}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").includes(t);
    return CATEGORY_ORDER.map((c) => ({ category: c, items: modules.filter((m) => m.category === c && match(m)) })).filter((g) => g.items.length);
  }, [modules, q]);

  return (
    <aside className="absolute inset-y-3 left-3 z-20 flex w-72 flex-col overflow-hidden rounded-xl border border-[#2e2e2e] bg-[#1b1b1b] shadow-2xl shadow-black/60">
      <div className="space-y-2 border-b border-[#2e2e2e] p-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">Adicionar módulo</p>
          <button type="button" onClick={onClose} className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-[#262626] hover:text-foreground" aria-label="Fechar">
            <X className="size-4" />
          </button>
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar módulo" className="h-9 pl-8" aria-label="Buscar módulo" />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {groups.map((g) => (
          <section key={g.category}>
            <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
              {CATEGORY_LABEL[g.category]}
              {g.category === "trigger" && hasTrigger && <span className="ml-1 font-normal normal-case">(o fluxo já tem um)</span>}
            </h3>
            <ul className="space-y-1">
              {g.items.map((m) => {
                const Icon = iconFor(m.type, m.category);
                const disabled = m.category === "trigger" && hasTrigger;
                return (
                  <li key={m.type}>
                    <button
                      type="button"
                      draggable={!disabled}
                      disabled={disabled}
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_MIME, m.type);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onClick={() => onAdd(m.type)}
                      title={m.description}
                      className={cn(
                        "flex w-full cursor-grab items-center gap-2.5 rounded-lg border border-transparent px-2 py-1.5 text-left transition-colors hover:border-[#3a3a3a] hover:bg-[#262626] active:cursor-grabbing",
                        disabled && "cursor-not-allowed opacity-40 hover:border-transparent hover:bg-transparent",
                      )}
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md text-white shadow-sm" style={{ background: moduleColor(m.type, m.category) }}>
                        <Icon className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1 truncate text-[13px] font-medium">
                          {m.label}
                          {m.requiresAi && <Sparkles className={cn("size-3 shrink-0", aiConfigured ? "text-violet-400" : "text-muted")} aria-label="Usa IA" />}
                        </span>
                        <span className="block truncate text-[11px] text-muted">{m.description}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {!groups.length && <p className="px-1 text-sm text-muted">Nenhum módulo encontrado.</p>}
      </div>
    </aside>
  );
}
