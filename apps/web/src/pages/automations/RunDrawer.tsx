import type { ReactNode } from "react";
import { Link } from "react-router";
import { Dialog as D } from "radix-ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircle, CheckCircle2, CircleDashed, Clock, Loader2, MessageSquareText, RotateCw, SkipForward, Square, X } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/auth/AuthProvider";
import { cn, formatDateTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge, Skeleton } from "@/components/ui/primitives";
import { ErrorState } from "@/components/states";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE, useCatalog, WAITING_LABEL, type RunDetail } from "./types";

/** Painel lateral genérico (mesmo visual do restante da plataforma). */
export function Sheet({ open, onOpenChange, title, children, width = "max-w-xl" }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; children: ReactNode; width?: string }) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <D.Content className={cn("fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l bg-surface shadow-2xl outline-none", width)}>
          <div className="flex h-14 shrink-0 items-center justify-between border-b px-5">
            <D.Title className="text-sm font-semibold">{title}</D.Title>
            <D.Description className="sr-only">{title}</D.Description>
            <D.Close asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label="Fechar">
                <X />
              </Button>
            </D.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

const STEP_ICON: Record<string, { icon: typeof CheckCircle2; className: string }> = {
  COMPLETED: { icon: CheckCircle2, className: "text-success" },
  FAILED: { icon: AlertCircle, className: "text-danger" },
  WAITING: { icon: Clock, className: "text-warning" },
  RUNNING: { icon: Loader2, className: "animate-spin text-primary" },
  SKIPPED: { icon: SkipForward, className: "text-muted" },
};

const MSG_STATUS: Record<string, string> = {
  QUEUED: "Na fila",
  SENDING: "Enviando",
  SENT: "Enviada",
  DELIVERED: "Entregue",
  READ: "Lida",
  FAILED: "Falhou",
  CANCELLED: "Cancelada",
  DRAFT: "Rascunho",
};

const OUTCOME_LABEL: Record<string, string> = {
  completed: "Fluxo concluído",
  opted_out: "Lead pediu para não receber mensagens",
  human_reply: "Um atendente assumiu a conversa",
  replaced: "Substituída por outra automação",
  cancelled: "Cancelada",
  no_path: "Fim do caminho",
};

function durationText(ms: number | null) {
  if (ms == null) return null;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1).replace(".", ",")} h`;
  return `${(ms / 86_400_000).toFixed(1).replace(".", ",")} d`;
}

/** Campos do resultado do passo que valem mostrar em texto (o restante fica em "Detalhes técnicos"). */
function highlights(output: unknown): { label: string; value: string }[] {
  if (!output || typeof output !== "object") return [];
  const o = output as Record<string, unknown>;
  const pick: [string, string][] = [
    ["text", "Mensagem"],
    ["reply", "Resposta do agente"],
    ["answered", "Cliente disse"],
    ["intent", "Intenção"],
    ["reason", "Motivo"],
    ["branch", "Caminho"],
    ["handle", "Saída"],
    ["until", "Até"],
  ];
  return pick
    .filter(([k]) => typeof o[k] === "string" || typeof o[k] === "number" || typeof o[k] === "boolean")
    .map(([k, label]) => ({ label, value: k === "until" ? formatDateTime(String(o[k])) : String(o[k]) }));
}

export function RunDrawer({ runId, onOpenChange, onFocusNode }: { runId: string | null; onOpenChange: (o: boolean) => void; onFocusNode?: (nodeId: string) => void }) {
  return (
    <Sheet open={!!runId} onOpenChange={onOpenChange} title="Execução">
      {runId && <RunTimeline runId={runId} onFocusNode={onFocusNode} />}
    </Sheet>
  );
}

export function RunTimeline({ runId, onFocusNode }: { runId: string; onFocusNode?: (nodeId: string) => void }) {
  const { me } = useAuth();
  const canManage = me?.role === "OWNER" || me?.role === "ADMIN";
  const qc = useQueryClient();
  const catalog = useCatalog();
  const q = useQuery({
    queryKey: ["automations", "run", runId],
    queryFn: () => api<RunDetail>(`/api/automations/runs/${runId}`),
    refetchInterval: (query) => (["RUNNING", "WAITING"].includes(query.state.data?.status ?? "") ? 5000 : false),
  });
  const after = (r: RunDetail) => {
    qc.setQueryData(["automations", "run", runId], r);
    void qc.invalidateQueries({ queryKey: ["automations", "runs"] });
    void qc.invalidateQueries({ queryKey: ["automations", "list"] });
  };
  const cancel = useMutation({
    mutationFn: () => api<RunDetail>(`/api/automations/runs/${runId}/cancel`, { method: "POST" }),
    onSuccess: (r) => {
      after(r);
      toast.success("Execução cancelada. Mensagens pendentes não serão enviadas.");
    },
    onError: (e) => toast.error(e.message),
  });
  const retry = useMutation({
    mutationFn: () => api<RunDetail>(`/api/automations/runs/${runId}/retry`, { method: "POST" }),
    onSuccess: (r) => {
      after(r);
      toast.success("Execução retomada a partir do módulo que falhou.");
    },
    onError: (e) => toast.error(e.message),
  });

  if (q.isLoading)
    return (
      <div className="space-y-3 p-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  if (q.isError) return <ErrorState message={q.error.message} onRetry={() => void q.refetch()} />;
  const r = q.data!;
  const active = r.status === "RUNNING" || r.status === "WAITING";
  const nodeName = (id: string) => {
    const node = r.graph.nodes.find((n) => n.id === id);
    return node?.data.label || r.steps.find((s) => s.nodeId === id)?.label || (node && catalog.data?.map.get(node.type)?.label) || "módulo";
  };

  return (
    <div className="space-y-6 p-5">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={RUN_STATUS_TONE[r.status]}>{RUN_STATUS_LABEL[r.status]}</Badge>
          {r.isTest && <Badge tone="primary">Teste</Badge>}
          <span className="text-xs text-muted">Versão {r.version.number}</span>
        </div>
        <div>
          <Link to={`/automacoes/${r.automation.id}`} className="text-sm font-semibold hover:text-primary">
            {r.automation.name}
          </Link>
          <p className="text-sm text-muted">
            {r.lead.contactName ? `${r.lead.contactName} · ` : ""}
            {r.lead.companyName}
            {r.lead.phone ? ` · ${r.lead.phone}` : ""}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <dt className="text-muted">Início</dt>
            <dd>{formatDateTime(r.startedAt)}</dd>
          </div>
          <div>
            <dt className="text-muted">{r.completedAt ? "Fim" : "Última atualização"}</dt>
            <dd>{formatDateTime(r.completedAt ?? r.updatedAt)}</dd>
          </div>
        </dl>
        {r.status === "WAITING" && (
          <p className="rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs">
            Aguardando {WAITING_LABEL[r.waitingFor ?? ""] ?? "o próximo passo"}
            {r.currentNodeId ? ` em "${nodeName(r.currentNodeId)}"` : ""}
            {r.waitUntil ? ` até ${formatDateTime(r.waitUntil)}` : ""}.
          </p>
        )}
        {r.error && <p className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">{r.error}</p>}
        {r.outcome && !r.error && <p className="text-xs text-muted">Resultado: {OUTCOME_LABEL[r.outcome] ?? r.outcome}</p>}
        <div className="flex flex-wrap gap-2">
          {active && (
            <Button size="sm" variant="secondary" loading={cancel.isPending} onClick={() => cancel.mutate()}>
              <Square /> Cancelar execução
            </Button>
          )}
          {r.status === "FAILED" && canManage && (
            <Button size="sm" loading={retry.isPending} onClick={() => retry.mutate()}>
              <RotateCw /> Tentar novamente
            </Button>
          )}
        </div>
      </div>

      <section>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted">Linha do tempo</h3>
        <ol className="relative space-y-1 border-l pl-5">
          {r.steps.map((s) => {
            const meta = STEP_ICON[s.status] ?? { icon: CircleDashed, className: "text-muted" };
            const Icon = meta.icon;
            const hl = highlights(s.output);
            return (
              <li key={s.id} className="relative pb-3">
                <span className="absolute -left-[29px] top-0.5 flex size-4 items-center justify-center rounded-full bg-surface">
                  <Icon className={cn("size-4", meta.className)} />
                </span>
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    className={cn("text-left text-sm font-medium", onFocusNode && "hover:text-primary")}
                    onClick={() => onFocusNode?.(s.nodeId)}
                    disabled={!onFocusNode}
                  >
                    {s.label}
                  </button>
                  <span className="shrink-0 text-[11px] text-muted">{formatDateTime(s.startedAt)}</span>
                </div>
                <p className="text-[11px] text-muted">
                  {s.status === "WAITING" ? "Em espera" : durationText(s.durationMs)}
                  {s.attempt > 1 ? ` · tentativa ${s.attempt}` : ""}
                </p>
                {s.error && <p className="mt-1 text-xs text-danger">{s.error}</p>}
                {hl.length > 0 && (
                  <dl className="mt-1.5 space-y-0.5 rounded-lg bg-surface-muted/60 px-2.5 py-1.5 text-xs">
                    {hl.map((h) => (
                      <div key={h.label} className="flex gap-1.5">
                        <dt className="shrink-0 text-muted">{h.label}:</dt>
                        <dd className="min-w-0 whitespace-pre-wrap break-words">{h.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </li>
            );
          })}
          {r.scheduled.map((j) => (
            <li key={`${j.kind}-${j.runAt}`} className="relative pb-3 opacity-70">
              <span className="absolute -left-[29px] top-0.5 flex size-4 items-center justify-center rounded-full bg-surface">
                <CircleDashed className="size-4 text-muted" />
              </span>
              <p className="text-sm">{j.kind === "TIMEOUT" ? "Fim da espera" : j.kind === "REPLY" ? "Processar resposta" : "Próximo módulo"}: {nodeName(j.nodeId)}</p>
              <p className="text-[11px] text-muted">Agendado para {formatDateTime(j.runAt)}</p>
            </li>
          ))}
        </ol>
      </section>

      {r.messages.length > 0 && (
        <section>
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted">Mensagens desta execução</h3>
          <ul className="space-y-2">
            {r.messages.map((m) => (
              <li key={m.id} className="rounded-lg border px-3 py-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                  <span className="flex items-center gap-1">
                    <MessageSquareText className="size-3.5" /> {m.mediaKind ? `${m.mediaKind.toLowerCase()} · ` : ""}
                    {MSG_STATUS[m.status] ?? m.status}
                  </span>
                  <span>{formatDateTime(m.sentAt ?? m.sendAfter ?? m.createdAt)}</span>
                </div>
                {m.body && <p className="mt-1 whitespace-pre-wrap text-sm">{m.body}</p>}
                {m.error && <p className="mt-1 text-xs text-danger">{m.error}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <details className="text-xs">
        <summary className="cursor-pointer text-muted">Detalhes técnicos</summary>
        <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-surface-muted p-3 text-[11px]">{JSON.stringify({ id: r.id, trigger: r.triggerType, context: r.context, steps: r.steps.map((s) => ({ node: s.nodeId, type: s.nodeType, status: s.status, output: s.output })) }, null, 2)}</pre>
      </details>
    </div>
  );
}
