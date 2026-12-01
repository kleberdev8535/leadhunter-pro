import { useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus, Rocket, Sparkles, Trash2, X } from "lucide-react";
import { useAuth } from "@/auth/AuthProvider";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, Input } from "@/components/ui/primitives";
import type { Catalog } from "../types";

interface Plan {
  action: "MISSION" | "CRM_MESSAGES" | "REPORT" | "UNSUPPORTED";
  summary: string;
  niches: string[];
  customNiche: string | null;
  city: string | null;
  state: string | null;
  neighborhood: string | null;
  quantity: number;
  website: "any" | "with" | "without";
  minRating: number | null;
  minReviews: number | null;
  sendMessages: boolean;
  templates: string[];
  followUp: string | null;
  warnings: string[];
  missing: string[];
  usedAi: boolean;
}

const area = "w-full rounded-lg border bg-surface px-3 py-2 text-sm shadow-xs focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15";
const EXAMPLE = "Ex.: Prospectem 50 restaurantes de São Paulo sem site e enviem mensagem no WhatsApp, num tom descontraído, oferecendo a plaquinha NFC com cardápio online e perguntando se posso mandar um vídeo.";
const errorText = (e: Error) => (e instanceof ApiError && e.details?.length ? e.details.map((d) => d.message).join(" · ") : e.message);

/** Pedido em texto livre: os agentes montam o plano, a pessoa confere e só então a missão começa. */
export function CommandBox() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const [prompt, setPrompt] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [legal, setLegal] = useState(false);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ai = useQuery({ queryKey: ["integrations", "ai"], queryFn: () => api<{ configured: boolean; status: string }>("/api/integrations/ai") });
  const catalog = useQuery({ queryKey: ["office", "catalog"], queryFn: () => api<Catalog>("/api/office/catalog"), staleTime: Infinity });

  const interpret = useMutation({
    mutationFn: () => api<Plan>("/api/office/command/plan", { method: "POST", body: { prompt: prompt.trim() }, timeoutMs: 130_000 }),
    onSuccess: (p) => { setPlan(p); setLegal(false); setError(null); setKey(crypto.randomUUID()); },
    onError: (e) => setError(errorText(e)),
  });
  const start = useMutation({
    mutationFn: (p: Plan) => {
      const templates = p.templates.map((t) => t.trim()).filter(Boolean);
      const message = { templates: templates.length ? templates : undefined, followUp: p.followUp?.trim() || undefined, senderName: me?.user.name.slice(0, 80) };
      const legalBasis = p.sendMessages ? "LEGITIMATE_INTEREST" : undefined;
      if (p.action === "MISSION") {
        return api("/api/office/team-runs", { method: "POST", body: {
          search: { niches: p.niches, customNiche: p.customNiche ?? undefined, city: p.city, state: p.state, neighborhood: p.neighborhood ?? undefined, quantity: p.quantity, website: p.website, minRating: p.minRating ?? undefined, minReviews: p.minReviews ?? undefined, requirePhone: true, requireWhatsapp: p.sendMessages, onlyNotInCrm: true },
          // Todas as empresas encontradas seguem adiante: quem define os filtros é o pedido.
          minScore: 0, messageKind: "INITIAL", writeMessages: p.sendMessages || templates.length > 0, autoSend: p.sendMessages, legalBasis, report: true,
          ...message, description: prompt.trim().slice(0, 1000), idempotencyKey: key,
        } });
      }
      const body = p.action === "REPORT"
        ? { taskType: "GENERATE_REPORT", parameters: { days: 30 } }
        : { taskType: "GENERATE_MESSAGES", parameters: { kind: "INITIAL", freshOnly: true, limit: p.quantity, autoSend: p.sendMessages, legalBasis, ...message } };
      return api("/api/office/tasks", { method: "POST", body: { ...body, description: prompt.trim().slice(0, 1000), idempotencyKey: key } });
    },
    onSuccess: () => { toast.success("Pedido entregue aos agentes"); setPlan(null); setPrompt(""); void qc.invalidateQueries({ queryKey: ["office"] }); },
    onError: (e) => setError(errorText(e)),
  });

  const patch = (p: Partial<Plan>) => setPlan((old) => (old ? { ...old, ...p } : old));
  const label = (k: string) => catalog.data?.niches.find((n) => n.key === k)?.label ?? k;
  const confirm = () => {
    if (!plan) return;
    if (plan.action === "MISSION" && (!plan.city?.trim() || !plan.state?.trim())) return setError("Informe a cidade e o estado.");
    if (plan.sendMessages && !plan.templates.some((t) => t.trim())) return setError("Escreva ao menos uma mensagem.");
    if (plan.sendMessages && !legal) return setError("Confirme a declaração de contato comercial para enviar.");
    setError(null);
    start.mutate(plan);
  };

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="size-4 text-primary" />
        <h2 className="text-sm font-semibold">O que seus agentes devem fazer?</h2>
        {ai.data && (ai.data.configured
          ? <Badge tone={ai.data.status === "INVALID" ? "danger" : "success"}>{ai.data.status === "INVALID" ? "Chave de IA recusada" : "IA ligada"}</Badge>
          : <Link to="/configuracoes" onClick={() => sessionStorage.setItem("lh-settings-tab", "ia")} className="text-xs text-primary underline">Leitura básica · ligar a IA</Link>)}
      </div>

      {!plan ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setError(null); interpret.mutate(); }}>
          <textarea aria-label="Pedido aos agentes" rows={4} maxLength={4000} className={area} placeholder={EXAMPLE} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={prompt.trim().length < 5} loading={interpret.isPending}><Sparkles /> {interpret.isPending ? "Montando o plano…" : "Montar o plano"}</Button>
            <span className="text-xs text-muted">Nada é enviado antes de você confirmar.</span>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-lg bg-surface-muted p-3 text-sm">
            <p className="flex-1">{plan.summary}</p>
            <button type="button" aria-label="Voltar ao pedido" onClick={() => { setPlan(null); setError(null); }}><X className="size-4 text-muted" /></button>
          </div>
          {plan.missing.length > 0 && <p className="text-sm text-warning">Falta informar: {plan.missing.join("; ")}.</p>}
          {plan.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-muted">{plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}

          {plan.action === "MISSION" && (
            <>
              <div className="flex flex-wrap gap-1.5">
                {plan.niches.map((n) => (
                  <span key={n} className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2.5 py-1 text-xs text-primary">{label(n)}
                    {(plan.niches.length > 1 || plan.customNiche) && <button type="button" aria-label={`Tirar ${label(n)}`} onClick={() => patch({ niches: plan.niches.filter((x) => x !== n) })}><X className="size-3" /></button>}
                  </span>
                ))}
                {plan.customNiche && <span className="rounded-full bg-primary-soft px-2.5 py-1 text-xs text-primary">{plan.customNiche}</span>}
                {plan.minRating !== null && <Badge>Nota mínima {plan.minRating}</Badge>}
                {plan.minReviews !== null && <Badge>Mín. {plan.minReviews} avaliações</Badge>}
              </div>
              <div className="grid gap-3 sm:grid-cols-5">
                <Field label="Quantidade" htmlFor="cb-q"><Input id="cb-q" type="number" min={1} max={250} value={plan.quantity} onChange={(e) => patch({ quantity: Number(e.target.value) })} /></Field>
                <Field label="Cidade" htmlFor="cb-c"><Input id="cb-c" value={plan.city ?? ""} onChange={(e) => patch({ city: e.target.value })} /></Field>
                <Field label="Estado" htmlFor="cb-s"><Input id="cb-s" maxLength={2} value={plan.state ?? ""} onChange={(e) => patch({ state: e.target.value.toUpperCase() })} /></Field>
                <Field label="Bairro" htmlFor="cb-b"><Input id="cb-b" value={plan.neighborhood ?? ""} onChange={(e) => patch({ neighborhood: e.target.value })} /></Field>
                <Field label="Site" htmlFor="cb-w">
                  <select id="cb-w" className={`${area} h-10`} value={plan.website} onChange={(e) => patch({ website: e.target.value as Plan["website"] })}>
                    <option value="any">Com ou sem</option><option value="without">Sem site</option><option value="with">Com site</option>
                  </select>
                </Field>
              </div>
            </>
          )}
          {plan.action === "CRM_MESSAGES" && <Field label="Até quantos leads ainda não chamados" htmlFor="cb-l"><Input id="cb-l" className="max-w-32" type="number" min={1} max={250} value={plan.quantity} onChange={(e) => patch({ quantity: Number(e.target.value) })} /></Field>}

          {(plan.action === "MISSION" || plan.action === "CRM_MESSAGES") && (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-[var(--primary)]" checked={plan.sendMessages} onChange={(e) => patch({ sendMessages: e.target.checked })} /> Enviar pelo WhatsApp automaticamente</label>
              {(plan.sendMessages || plan.templates.length > 0) && (
                <>
                  <p className="text-xs text-muted">{plan.templates.length > 1 ? `${plan.templates.length} versões, alternadas entre as empresas.` : "Todas as empresas recebem este texto."} Use {"{empresa}"}, {"{cidade}"} e {"{remetente}"} (hoje: {me?.user.name}). A linha "responda SAIR" entra sozinha no final.</p>
                  {plan.templates.map((t, i) => (
                    <div key={i} className="flex gap-2">
                      <textarea aria-label={`Mensagem ${i + 1}`} rows={5} maxLength={1200} className={area} value={t} onChange={(e) => patch({ templates: plan.templates.map((x, j) => (j === i ? e.target.value : x)) })} />
                      <Button size="icon" variant="ghost" aria-label={`Excluir mensagem ${i + 1}`} onClick={() => patch({ templates: plan.templates.filter((_, j) => j !== i) })}><Trash2 /></Button>
                    </div>
                  ))}
                  {plan.templates.length < 5 && <Button size="sm" variant="secondary" onClick={() => patch({ templates: [...plan.templates, ""] })}><Plus /> Outra versão</Button>}
                  {plan.sendMessages && (
                    <Field label="Lembrete para quem não responder" htmlFor="cb-f" hint={<span className="text-xs text-muted">Vazio = sem lembrete</span>}>
                      <textarea id="cb-f" rows={2} maxLength={1200} className={area} value={plan.followUp ?? ""} onChange={(e) => patch({ followUp: e.target.value })} />
                    </Field>
                  )}
                </>
              )}
              {plan.sendMessages && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={legal} onChange={(e) => setLegal(e.target.checked)} /> Confirmo que é contato comercial com empresas (legítimo interesse) e que respeitarei quem pedir para sair</label>}
            </div>
          )}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex flex-wrap gap-2">
            {plan.action !== "UNSUPPORTED" && <Button onClick={confirm} loading={start.isPending}><Rocket /> {plan.sendMessages ? "Confirmar e enviar" : "Confirmar e executar"}</Button>}
            <Button variant="secondary" onClick={() => { setPlan(null); setError(null); }}>Mudar o pedido</Button>
          </div>
        </div>
      )}
    </Card>
  );
}
