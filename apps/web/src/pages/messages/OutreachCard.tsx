import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Pause, Play, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Badge, Card } from "@/components/ui/primitives";

type Tone = "neutral" | "warning" | "success" | "danger" | "primary";
interface Outreach {
  state: "PAUSED" | "DISCONNECTED" | "DAILY_LIMIT" | "OUT_OF_HOURS" | "ACTIVE";
  paused: boolean;
  window: { start: number; end: number; weekends: boolean };
  sentToday: number;
  dailyLimit: number;
  intervalSec: number;
  nextAt: string;
  counts: { pending: number; followUps: number; sent: number; failed: number; skipped: number };
  items: { id: string; companyName: string; kind: string; status: string; reason: string | null; body: string | null; notBefore: string }[];
}
const STATE: Record<Outreach["state"], { label: string; tone: Tone }> = {
  ACTIVE: { label: "Ativo", tone: "success" },
  PAUSED: { label: "Pausado", tone: "warning" },
  DISCONNECTED: { label: "Aguardando o WhatsApp conectar", tone: "danger" },
  DAILY_LIMIT: { label: "Limite de hoje atingido", tone: "neutral" },
  OUT_OF_HOURS: { label: "Fora do horário de envio", tone: "neutral" },
};
const ITEM: Record<string, { label: string; tone: Tone }> = {
  PENDING: { label: "Programada", tone: "primary" },
  QUEUED: { label: "Saindo", tone: "warning" },
  SENT: { label: "Enviada", tone: "success" },
  FAILED: { label: "Falhou", tone: "danger" },
  SKIPPED: { label: "Pulada", tone: "neutral" },
  CANCELLED: { label: "Cancelada", tone: "neutral" },
};

export function OutreachCard() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["whatsapp", "outreach"], queryFn: () => api<Outreach>("/api/whatsapp/outreach"), refetchInterval: 10_000 });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["whatsapp", "outreach"] });
  const pause = useMutation({
    mutationFn: (paused: boolean) => api("/api/whatsapp/outreach/pause", { method: "POST", body: { paused } }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api(`/api/whatsapp/outreach/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const d = q.data;
  const sending = d?.state === "ACTIVE" && d.counts.pending > 0;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!sending) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [sending]);
  if (!d || (d.items.length === 0 && !d.paused)) return null;
  const st = d.state === "ACTIVE" && d.counts.pending === 0 ? { label: "Nada para enviar agora", tone: "neutral" as const } : STATE[d.state];
  const wait = Math.max(0, Math.ceil((new Date(d.nextAt).getTime() - now) / 1000));
  const done = d.counts.sent + d.counts.failed + d.counts.skipped;
  const total = done + d.counts.pending;
  const minutes = Math.ceil((wait + Math.max(0, d.counts.pending - 1) * d.intervalSec) / 60);
  const overLimit = d.counts.pending > d.dailyLimit - d.sentToday;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <span className="flex items-center gap-2 font-semibold"><Bot className="size-4 text-primary" /> Envio automático</span>
        <Badge tone={st.tone}>{st.label}</Badge>
        <span className="text-xs text-muted">
          {d.counts.pending} na fila · {d.counts.sent} enviadas · {d.counts.failed} falhas · {d.counts.skipped} puladas{d.counts.followUps ? ` · ${d.counts.followUps} follow-ups agendados` : ""} · hoje {d.sentToday}/{d.dailyLimit} · {d.window.start}h–{d.window.end}h{d.window.weekends ? "" : ", seg. a sex."}
        </span>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>{open ? "Ocultar" : "Ver lista"}</Button>
          <Button size="sm" variant="secondary" loading={pause.isPending} onClick={() => pause.mutate(!d.paused)}>{d.paused ? <><Play /> Retomar</> : <><Pause /> Pausar</>}</Button>
        </div>
      </div>
      {d.counts.pending > 0 && (
        <div className="space-y-1.5">
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted"><div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
          <p className="text-xs text-muted">
            {sending
              ? <><span className="font-medium text-foreground">{wait > 0 ? `Próxima mensagem em ${wait}s` : "Enviando a próxima…"}</span> · sai uma a cada {d.intervalSec}s para proteger seu número · {overLimit ? "parte fica para amanhã, pelo limite diário" : `termina em cerca de ${minutes} min`}</>
              : "As mensagens continuam guardadas e saem sozinhas quando o envio voltar."}
          </p>
        </div>
      )}
      {open && (
        <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
          {d.items.map((i) => (
            <li key={i.id} className="flex items-center gap-3 rounded-lg border px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{i.companyName}{i.kind === "FOLLOW_UP" && <span className="font-normal text-muted"> · follow-up a partir de {new Date(i.notBefore).toLocaleDateString("pt-BR")}</span>}</p>
                {(i.reason ?? i.body) && <p className="truncate text-xs text-muted" title={i.reason ?? i.body ?? ""}>{i.reason ?? i.body}</p>}
              </div>
              <Badge tone={ITEM[i.status]?.tone ?? "neutral"}>{ITEM[i.status]?.label ?? i.status}</Badge>
              {i.status === "PENDING" && <button type="button" aria-label={`Cancelar mensagem para ${i.companyName}`} onClick={() => cancel.mutate(i.id)} className="rounded p-1 text-muted hover:text-danger"><X className="size-4" /></button>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
