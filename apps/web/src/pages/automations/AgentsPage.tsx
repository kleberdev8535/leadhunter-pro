import { useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Bot, Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/auth/AuthProvider";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, Input, Skeleton } from "@/components/ui/primitives";
import { ConfirmDialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/states";
import { AutomationsHeader } from "./AutomationsHeader";
import { Sheet } from "./RunDrawer";
import { AGENT_ROLE_LABEL, useEditorOptions, type ConversationAgent } from "./types";

const textareaCls = "min-h-24 w-full rounded-lg border bg-surface px-3 py-2 text-sm shadow-xs focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15 disabled:opacity-60";

type Draft = Omit<ConversationAgent, "id"> & { id?: string };
const EMPTY: Draft = { role: "SALES", name: "", instructions: "", knowledgeBase: "", tone: "cordial e objetivo", isActive: true };

export function AgentsPage() {
  const { me } = useAuth();
  const canManage = me?.role === "OWNER" || me?.role === "ADMIN";
  const qc = useQueryClient();
  const options = useEditorOptions(); // garante a criação dos agentes padrão e informa se há chave de IA
  const agents = useQuery({ queryKey: ["automations", "agents"], queryFn: () => api<ConversationAgent[]>("/api/automations/agents"), enabled: options.isSuccess });
  const [editing, setEditing] = useState<Draft | null>(null);
  const [toDelete, setToDelete] = useState<ConversationAgent | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["automations", "agents"] });
    void qc.invalidateQueries({ queryKey: ["automations", "options"] });
  };
  const save = useMutation({
    mutationFn: (d: Draft) => {
      const { id, ...body } = d;
      return id ? api(`/api/automations/agents/${id}`, { method: "PATCH", body }) : api("/api/automations/agents", { method: "POST", body });
    },
    onSuccess: () => {
      toast.success("Agente salvo.");
      setEditing(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<{ deactivated: boolean }>(`/api/automations/agents/${id}`, { method: "DELETE" }),
    onSuccess: (r) => {
      toast.success(r.deactivated ? "O agente está em uso numa automação: ele foi desativado em vez de excluído." : "Agente excluído.");
      setToDelete(null);
      setEditing(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div>
      <AutomationsHeader
        title="Agentes de IA"
        description="Perfis que conversam com os leads nos módulos de IA: instruções, tom e a base de conhecimento que eles podem usar."
        actions={
          canManage && (
            <Button onClick={() => setEditing({ ...EMPTY })}>
              <Plus /> Novo agente
            </Button>
          )
        }
      />

      {options.data && !options.data.aiConfigured && (
        <Card className="mb-4 flex items-start gap-3 border-warning/40 bg-warning/5 p-4 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
          <p>
            Os agentes só respondem com a chave da IA cadastrada.{" "}
            <Link to="/configuracoes" className="font-medium text-primary hover:underline">
              Cadastrar em Configurações → Inteligência dos agentes
            </Link>
            . Sem ela, fluxos com módulos de IA não podem ser ativados; a classificação de intenção usa palavras-chave.
          </p>
        </Card>
      )}

      {agents.isLoading || options.isLoading ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      ) : agents.isError ? (
        <ErrorState message={agents.error.message} onRetry={() => void agents.refetch()} />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {agents.data?.map((a) => (
            <Card key={a.id} className="flex flex-col p-4">
              <div className="flex items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-violet-500/12 text-violet-600 dark:text-violet-400">
                  <Bot className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{a.name}</p>
                  <div className="mt-0.5 flex flex-wrap gap-1.5">
                    <Badge>{AGENT_ROLE_LABEL[a.role] ?? a.role}</Badge>
                    {!a.isActive && <Badge tone="warning">Inativo</Badge>}
                  </div>
                </div>
              </div>
              <p className="mt-3 line-clamp-3 flex-1 text-xs text-muted">{a.instructions || "Sem instruções."}</p>
              <div className="mt-3 flex items-center justify-between text-xs text-muted">
                <span>{a.knowledgeBase.trim() ? `Base de conhecimento: ${a.knowledgeBase.length.toLocaleString("pt-BR")} caracteres` : "Sem base de conhecimento"}</span>
                <Button size="sm" variant="secondary" onClick={() => setEditing({ ...a })}>
                  {canManage ? "Editar" : "Ver"}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={editing?.id ? "Editar agente" : "Novo agente"}>
        {editing && (
          <form
            className="space-y-4 p-5"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(editing);
            }}
          >
            <fieldset disabled={!canManage} className="space-y-4">
              <Field label="Nome" htmlFor="ag-name">
                <Input id="ag-name" value={editing.name} maxLength={80} onChange={(e) => setEditing({ ...editing, name: e.target.value })} required minLength={2} />
              </Field>
              <Field label="Função" htmlFor="ag-role">
                <select id="ag-role" className="h-10 w-full rounded-lg border bg-surface px-3 text-sm" value={editing.role} onChange={(e) => setEditing({ ...editing, role: e.target.value })}>
                  {Object.entries(AGENT_ROLE_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Tom de comunicação" htmlFor="ag-tone">
                <Input id="ag-tone" value={editing.tone} maxLength={120} onChange={(e) => setEditing({ ...editing, tone: e.target.value })} placeholder="Ex.: próximo, direto, sem formalidade excessiva" />
              </Field>
              <Field label="Instruções" htmlFor="ag-inst">
                <textarea id="ag-inst" className={textareaCls} rows={6} maxLength={6000} value={editing.instructions} onChange={(e) => setEditing({ ...editing, instructions: e.target.value })} placeholder="Como o agente deve conduzir a conversa." />
              </Field>
              <Field
                label="Base de conhecimento"
                htmlFor="ag-kb"
                hint={<span className="text-[11px] text-muted">{editing.knowledgeBase.length.toLocaleString("pt-BR")}/20.000</span>}
              >
                <textarea id="ag-kb" className={textareaCls} rows={10} maxLength={20000} value={editing.knowledgeBase} onChange={(e) => setEditing({ ...editing, knowledgeBase: e.target.value })} placeholder="Produtos, preços, condições, garantias, prazos, perguntas frequentes." />
                <p className="text-[11px] text-muted">O agente nunca inventa preços, condições ou garantias: só usa o que estiver escrito aqui ou na base de conhecimento do módulo.</p>
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="accent-primary" checked={editing.isActive} onChange={(e) => setEditing({ ...editing, isActive: e.target.checked })} />
                Agente ativo
              </label>
            </fieldset>
            {canManage && (
              <div className="flex items-center justify-between border-t pt-4">
                {editing.id ? (
                  <Button type="button" variant="ghost" className="text-danger" onClick={() => setToDelete(agents.data?.find((a) => a.id === editing.id) ?? null)}>
                    <Trash2 /> Excluir
                  </Button>
                ) : (
                  <span />
                )}
                <Button type="submit" loading={save.isPending}>
                  Salvar agente
                </Button>
              </div>
            )}
          </form>
        )}
      </Sheet>

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Excluir agente?"
        description="Se ele estiver em uso em alguma automação, será apenas desativado para não quebrar o fluxo."
        confirmLabel="Excluir"
        destructive
        loading={remove.isPending}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)}
      />
    </div>
  );
}
