import { useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { api } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { formatRelative } from "@/lib/utils";
import { Badge, Card, Skeleton } from "@/components/ui/primitives";
import { EmptyState, ErrorState } from "@/components/states";
import { AutomationsHeader } from "./AutomationsHeader";
import { RunDrawer } from "./RunDrawer";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE, WAITING_LABEL, type AutomationSummary, type RunSummary, type RunsOverview } from "./types";

const selectCls = "h-9 rounded-lg border bg-surface px-2.5 text-sm shadow-xs focus:border-primary focus:outline-none";

export function RunsPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const automationId = params.get("automacao") ?? "";
  const status = params.get("status") ?? "";
  const includeTests = params.get("testes") === "1";
  const [openRun, setOpenRun] = useState<string | null>(params.get("execucao"));

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const overview = useQuery({ queryKey: ["automations", "runs", "overview"], queryFn: () => api<RunsOverview>("/api/automations/runs/overview"), refetchInterval: 30_000 });
  const automations = useQuery({ queryKey: ["automations", "list"], queryFn: () => api<AutomationSummary[]>("/api/automations") });
  const qs = new URLSearchParams({ limit: "200" });
  if (automationId) qs.set("automationId", automationId);
  if (status) qs.set("status", status);
  if (includeTests) qs.set("includeTests", "true");
  const runs = useQuery({ queryKey: ["automations", "runs", qs.toString()], queryFn: () => api<RunSummary[]>(`/api/automations/runs?${qs}`), refetchInterval: 15_000, placeholderData: (p) => p });

  useRealtime({
    "automation:run_updated": () => {
      void qc.invalidateQueries({ queryKey: ["automations", "runs"] });
      if (openRun) void qc.invalidateQueries({ queryKey: ["automations", "run", openRun] });
    },
  });

  const o = overview.data;
  const kpis = [
    { label: "Leads em automação agora", value: o?.leadsInAutomation },
    { label: "Execuções em andamento", value: o?.running },
    { label: "Follow-ups agendados", value: o?.followUpsScheduled },
    { label: "Mensagens enviadas", value: o?.messagesSent, hint: "30 dias" },
    { label: "Respostas recebidas", value: o?.repliesReceived, hint: "30 dias" },
    { label: "Concluídas", value: o?.completed, hint: "30 dias" },
    { label: "Com erro", value: o?.failed, hint: "30 dias", danger: true },
    { label: "Leads convertidos", value: o?.converted, hint: "30 dias" },
  ];

  return (
    <div>
      <AutomationsHeader title="Execuções" description="O que cada automação está fazendo agora, passo a passo, e o resultado acumulado." />

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {kpis.map((k) => (
          <Card key={k.label} className="p-4">
            <p className="text-xs text-muted">
              {k.label}
              {k.hint && <span className="ml-1 opacity-70">· {k.hint}</span>}
            </p>
            {overview.isLoading ? <Skeleton className="mt-2 h-7 w-12" /> : <p className={`mt-1 text-2xl font-semibold tabular-nums ${k.danger && k.value ? "text-danger" : ""}`}>{k.value ?? "—"}</p>}
          </Card>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select className={selectCls} value={automationId} onChange={(e) => set("automacao", e.target.value)} aria-label="Filtrar por automação">
          <option value="">Todas as automações</option>
          {automations.data?.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select className={selectCls} value={status} onChange={(e) => set("status", e.target.value)} aria-label="Filtrar por status">
          <option value="">Todos os status</option>
          <option value="ACTIVE">Em andamento</option>
          <option value="WAITING">Aguardando</option>
          <option value="COMPLETED">Concluídas</option>
          <option value="FAILED">Com erro</option>
          <option value="CANCELLED">Canceladas</option>
        </select>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={includeTests} onChange={(e) => set("testes", e.target.checked ? "1" : "")} className="accent-primary" />
          Incluir testes
        </label>
      </div>

      {runs.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : runs.isError ? (
        <ErrorState message={runs.error.message} onRetry={() => void runs.refetch()} />
      ) : !runs.data?.length ? (
        <Card>
          <EmptyState icon={Activity} title="Nenhuma execução" description="Quando um gatilho disparar uma automação ativa, a execução aparece aqui em tempo real." />
        </Card>
      ) : (
        <Card className="divide-y overflow-hidden">
          {runs.data.map((r) => (
            <button key={r.id} type="button" onClick={() => setOpenRun(r.id)} className="flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-surface-muted/50 sm:flex-row sm:items-center sm:gap-4">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {r.lead.contactName || r.lead.companyName}
                  {r.lead.contactName && <span className="font-normal text-muted"> · {r.lead.companyName}</span>}
                </p>
                <p className="truncate text-xs text-muted">{r.automation.name}</p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                {r.isTest && <Badge tone="primary">Teste</Badge>}
                <Badge tone={RUN_STATUS_TONE[r.status]}>{RUN_STATUS_LABEL[r.status]}</Badge>
              </div>
              <p className="w-56 truncate text-xs text-muted sm:text-right">
                {r.status === "WAITING" && r.waitingFor ? `Aguardando ${WAITING_LABEL[r.waitingFor] ?? ""}` : r.error ? r.error : `Iniciada ${formatRelative(r.startedAt)}`}
              </p>
            </button>
          ))}
        </Card>
      )}

      <RunDrawer
        runId={openRun}
        onOpenChange={(o) => {
          if (!o) {
            setOpenRun(null);
            set("execucao", "");
          }
        }}
      />
    </div>
  );
}
