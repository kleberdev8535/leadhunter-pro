import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, Search } from "lucide-react";
import { api } from "@/lib/api";
import { cn, formatRelative } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge, Field, Input, Label, Skeleton } from "@/components/ui/primitives";
import { Dialog } from "@/components/ui/dialog";
import { RunTimeline, Sheet } from "../RunDrawer";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE, type AutomationSettings, type RunSummary } from "../types";

interface LeadRow {
  id: string;
  companyName: string;
  contactName: string | null;
  phone: string | null;
  hasWhatsapp: boolean | null;
}

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function LeadPicker({ multiple, selected, onChange }: { multiple: boolean; selected: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const leads = useQuery({
    queryKey: ["automations", "lead-picker", dq],
    queryFn: () => api<LeadRow[]>(`/api/crm/leads?${new URLSearchParams({ q: dq, limit: "30", whatsapp: "yes" })}`),
    placeholderData: (p) => p,
  });
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar lead por nome, empresa ou telefone" className="pl-9" aria-label="Buscar lead" />
      </div>
      <ul className="max-h-64 space-y-0.5 overflow-y-auto rounded-lg border p-1">
        {leads.isLoading && Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="m-1 h-9" />)}
        {leads.data?.length === 0 && <li className="p-3 text-center text-sm text-muted">Nenhum lead com WhatsApp encontrado.</li>}
        {leads.data?.map((l) => {
          const on = selected.includes(l.id);
          return (
            <li key={l.id}>
              <button
                type="button"
                onClick={() => onChange(multiple ? (on ? selected.filter((x) => x !== l.id) : [...selected, l.id].slice(0, 50)) : [l.id])}
                className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm", on ? "bg-primary-soft" : "hover:bg-surface-muted")}
              >
                <span className={cn("flex size-4 shrink-0 items-center justify-center rounded border", on && "border-primary bg-primary text-white")}>{on && <Check className="size-3" />}</span>
                <span className="min-w-0 flex-1 truncate">
                  {l.contactName ? `${l.contactName} · ` : ""}
                  {l.companyName}
                </span>
                <span className="text-xs text-muted">{l.phone}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function TestDialog({ open, onOpenChange, onRun, loading, whatsappConnected }: { open: boolean; onOpenChange: (o: boolean) => void; onRun: (leadId: string) => void; loading: boolean; whatsappConnected: boolean }) {
  const [sel, setSel] = useState<string[]>([]);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-lg"
      title="Testar fluxo"
      description="Roda o rascunho atual para um único lead, com mensagens reais. Sem limite de horário comercial; as esperas e os demais bloqueios continuam valendo."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button loading={loading} disabled={!sel[0]} onClick={() => sel[0] && onRun(sel[0])}>
            Iniciar teste
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="flex gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs">
          <AlertTriangle className="size-4 shrink-0 text-warning" />
          Use um número seu ou de alguém da equipe. O lead escolhido recebe as mensagens de verdade{whatsappConnected ? "." : ", mas o WhatsApp está desconectado: o teste fica aguardando até você conectar."}
        </p>
        <LeadPicker multiple={false} selected={sel} onChange={setSel} />
      </div>
    </Dialog>
  );
}

export function StartDialog({ open, onOpenChange, onStart, loading }: { open: boolean; onOpenChange: (o: boolean) => void; onStart: (ids: string[]) => void; loading: boolean }) {
  const [sel, setSel] = useState<string[]>([]);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-lg"
      title="Iniciar para leads"
      description="Coloca os leads escolhidos na versão publicada desta automação (até 50 por vez). Leads que já estão em outra automação são pulados."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button loading={loading} disabled={!sel.length} onClick={() => onStart(sel)}>
            Iniciar para {sel.length || ""} {sel.length === 1 ? "lead" : "leads"}
          </Button>
        </>
      }
    >
      <LeadPicker multiple selected={sel} onChange={setSel} />
    </Dialog>
  );
}

const switchCls = (on: boolean) => cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors", on ? "bg-primary" : "bg-slate-300 dark:bg-slate-600");
function Toggle({ label, help, value, onChange }: { label: string; help: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted">{help}</p>
      </div>
      <button type="button" role="switch" aria-checked={value} aria-label={label} onClick={() => onChange(!value)} className={switchCls(value)}>
        <span className={cn("inline-block size-5 rounded-full bg-white shadow transition-transform", value ? "translate-x-5" : "translate-x-0.5")} />
      </button>
    </div>
  );
}

export interface MetaDraft {
  name: string;
  description: string;
  settings: AutomationSettings;
}

export function SettingsDialog({ open, onOpenChange, value, onApply }: { open: boolean; onOpenChange: (o: boolean) => void; value: MetaDraft; onApply: (v: MetaDraft) => void }) {
  const [d, setD] = useState(value);
  useEffect(() => {
    if (open) setD(value);
  }, [open, value]);
  const s = d.settings;
  const set = (patch: Partial<AutomationSettings>) => setD({ ...d, settings: { ...s, ...patch } });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-lg"
      title="Configurações da automação"
      description="Valem para as próximas execuções depois de salvar e publicar."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            disabled={d.name.trim().length < 2}
            onClick={() => {
              onApply(d);
              onOpenChange(false);
            }}
          >
            Aplicar
          </Button>
        </>
      }
    >
      <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
        <Field label="Nome" htmlFor="set-name">
          <Input id="set-name" value={d.name} maxLength={120} onChange={(e) => setD({ ...d, name: e.target.value })} />
        </Field>
        <Field label="Descrição" htmlFor="set-desc">
          <Input id="set-desc" value={d.description} maxLength={500} onChange={(e) => setD({ ...d, description: e.target.value })} />
        </Field>
        <div className="space-y-4 border-t pt-4">
          <Toggle label="Só enviar no horário comercial" help="Desligado: as mensagens saem na hora. Ligado: fora da janela de envio (Configurações → WhatsApp) elas esperam o próximo horário permitido." value={s.respectBusinessHours} onChange={(v) => set({ respectBusinessHours: v })} />
          <Toggle label="Parar quando um atendente responder" help="Se alguém da equipe escrever para o lead, a automação é encerrada para ele." value={s.stopOnHumanReply} onChange={(v) => set({ stopOnHumanReply: v })} />
          <Toggle label="Permitir que o lead entre de novo" help="Desligado: cada lead passa por esta automação uma única vez." value={s.allowReentry} onChange={(v) => set({ allowReentry: v })} />
          <div className="space-y-1.5">
            <Label htmlFor="set-busy">Se o lead já estiver em outra automação</Label>
            <select id="set-busy" className="h-10 w-full rounded-lg border bg-surface px-3 text-sm" value={s.whenLeadBusy} onChange={(e) => set({ whenLeadBusy: e.target.value as AutomationSettings["whenLeadBusy"] })}>
              <option value="skip">Não iniciar esta (recomendado)</option>
              <option value="replace">Encerrar a outra e iniciar esta</option>
            </select>
            <p className="text-xs text-muted">Um lead fica em uma automação por vez: dois agentes nunca falam com o mesmo contato.</p>
          </div>
          <Field label="Máximo de mensagens por execução" htmlFor="set-max">
            <Input id="set-max" type="number" min={1} max={200} value={s.maxMessagesPerRun} onChange={(e) => set({ maxMessagesPerRun: Math.max(1, Math.min(200, Number(e.target.value) || 1)) })} className="w-28" />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

export function HistorySheet({ open, onOpenChange, automationId, runId, onSelectRun, onFocusNode }: { open: boolean; onOpenChange: (o: boolean) => void; automationId: string; runId: string | null; onSelectRun: (id: string | null) => void; onFocusNode: (nodeId: string) => void }) {
  const runs = useQuery({
    queryKey: ["automations", "runs", "editor", automationId],
    queryFn: () => api<RunSummary[]>(`/api/automations/runs?automationId=${automationId}&includeTests=true&limit=100`),
    enabled: open,
    refetchInterval: open ? 10_000 : false,
  });
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Histórico de execuções" width="max-w-md">
      {runId ? (
        <div>
          <div className="border-b px-5 py-2">
            <Button variant="ghost" size="sm" onClick={() => onSelectRun(null)}>
              <ArrowLeft /> Todas as execuções
            </Button>
          </div>
          <RunTimeline runId={runId} onFocusNode={onFocusNode} />
        </div>
      ) : runs.isLoading ? (
        <div className="space-y-2 p-5">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : !runs.data?.length ? (
        <p className="p-8 text-center text-sm text-muted">Nenhuma execução ainda. Use "Testar" para rodar o fluxo com um lead.</p>
      ) : (
        <ul className="divide-y">
          {runs.data.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onSelectRun(r.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-surface-muted/50">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{r.lead.contactName || r.lead.companyName}</p>
                  <p className="text-xs text-muted">Iniciada {formatRelative(r.startedAt)}</p>
                </div>
                {r.isTest && <Badge tone="primary">Teste</Badge>}
                <Badge tone={RUN_STATUS_TONE[r.status]}>{RUN_STATUS_LABEL[r.status]}</Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
