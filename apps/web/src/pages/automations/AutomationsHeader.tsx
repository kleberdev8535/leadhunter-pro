import type { ReactNode } from "react";
import { NavLink } from "react-router";
import { cn } from "@/lib/utils";

const TABS = [
  { to: "/automacoes", label: "Fluxos", end: true },
  { to: "/automacoes/execucoes", label: "Execuções" },
  { to: "/automacoes/midia", label: "Biblioteca de mídia" },
  { to: "/automacoes/agentes", label: "Agentes de IA" },
];

/** Cabeçalho comum das telas do módulo de automações. */
export function AutomationsHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-sm text-muted">{description}</p>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <nav className="-mb-px flex gap-1 overflow-x-auto border-b" aria-label="Seções de automações">
        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.end}
            className={({ isActive }) =>
              cn(
                "whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors",
                isActive ? "border-primary text-foreground" : "border-transparent text-muted hover:text-foreground",
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
