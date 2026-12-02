import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DropdownMenu } from "radix-ui";
import { toast } from "sonner";
import { Copy, MoreHorizontal, Pause, Pencil, Play, Plus, Trash2, Workflow } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/auth/AuthProvider";
import { formatRelative } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge, Card, Field, Input, Skeleton } from "@/components/ui/primitives";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/states";
import { AutomationsHeader } from "./AutomationsHeader";
import { STATUS_LABEL, STATUS_TONE, useCatalog, type AutomationDetail, type AutomationSummary } from "./types";

const menuItem = "flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-surface-muted";

export function AutomationsListPage() {
  const { me } = useAuth();
  const canManage = me?.role === "OWNER" || me?.role === "ADMIN";
  const qc = useQueryClient();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const list = useQuery({ queryKey: ["automations", "list"], queryFn: () => api<AutomationSummary[]>("/api/automations"), refetchInterval: 30_000 });
  const [creating, setCreating] = useState(false);
  const [toDelete, setToDelete] = useState<AutomationSummary | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["automations", "list"] });
  const onError = (e: Error) => {
    if (e instanceof ApiError && e.code === "INVALID_FLOW") toast.error(e.message, { description: "Abra o fluxo para ver os problemas destacados." });
    else toast.error(e.message);
  };

  const toggle = useMutation({
    mutationFn: (a: AutomationSummary) => api(`/api/automations/${a.id}/${a.status === "ACTIVE" ? "pause" : "activate"}`, { method: "POST" }),
    onSuccess: (_d, a) => {
      toast.success(a.status === "ACTIVE" ? "Automação pausada. As execuções ficam congeladas até reativar." : "Automação ativada.");
      void refresh();
    },
    onError,
  });
  const duplicate = useMutation({
    mutationFn: (id: string) => api<AutomationDetail>(`/api/automations/${id}/duplicate`, { method: "POST" }),
    onSuccess: (a) => {
      toast.success("Cópia criada como rascunho.");
      void refresh();
      navigate(`/automacoes/${a.id}`);
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/automations/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("Automação excluída. As execuções em andamento foram canceladas.");
      setToDelete(null);
      void refresh();
    },
    onError,
  });

  const triggerLabel = (type: string | null) => (type ? (catalog.data?.map.get(type)?.label ?? type) : "Sem gatilho");

  return (
    <div>
      <AutomationsHeader
        title="Automações"
        description="Funis que conversam com os leads no WhatsApp, com mensagens, esperas, agentes de IA e ações no CRM."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus /> Nova automação
          </Button>
        }
      />

      {list.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : list.isError ? (
        <ErrorState message={list.error.message} onRetry={() => void list.refetch()} />
      ) : !list.data?.length ? (
        <Card>
          <EmptyState
            icon={Workflow}
            title="Nenhuma automação ainda"
            description="Monte um funil arrastando módulos: gatilho, mensagens, esperas, agentes de IA e ações no CRM."
            action={
              <Button onClick={() => setCreating(true)}>
                <Plus /> Criar a primeira automação
              </Button>
            }
          />
        </Card>
      ) : (
        <>
          {/* Desktop: tabela */}
          <Card className="hidden overflow-hidden md:block">
            <table className="w-full text-sm">
              <thead className="border-b bg-surface-muted/50 text-left text-xs font-medium text-muted">
                <tr>
                  <th className="px-4 py-2.5">Automação</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Leads</th>
                  <th className="px-3 py-2.5 text-right">Execuções</th>
                  <th className="px-3 py-2.5 text-right">Conclusão</th>
                  <th className="px-3 py-2.5">Última execução</th>
                  <th className="w-12 px-3 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {list.data.map((a) => (
                  <tr key={a.id} className="group hover:bg-surface-muted/40">
                    <td className="max-w-md px-4 py-3">
                      <Link to={`/automacoes/${a.id}`} className="font-medium hover:text-primary">
                        {a.name}
                      </Link>
                      <p className="mt-0.5 truncate text-xs text-muted">{a.description || `${triggerLabel(a.triggerType)} · ${a.modules} módulos`}</p>
                    </td>
                    <td className="px-3 py-3">
                      <Badge tone={STATUS_TONE[a.status]}>{STATUS_LABEL[a.status]}</Badge>
                      {a.active > 0 && <span className="ml-2 text-xs text-muted">{a.active} em andamento</span>}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{a.leads}</td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      {a.runs}
                      {a.failed > 0 && <span className="ml-1 text-xs text-danger">({a.failed} falhas)</span>}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">{a.completionRate == null ? "—" : `${a.completionRate.toLocaleString("pt-BR")}%`}</td>
                    <td className="px-3 py-3 text-muted">{a.lastRunAt ? formatRelative(a.lastRunAt) : "Nunca"}</td>
                    <td className="px-3 py-3">
                      <RowMenu a={a} canManage={canManage} onToggle={() => toggle.mutate(a)} onDuplicate={() => duplicate.mutate(a.id)} onDelete={() => setToDelete(a)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          {/* Celular: cartões */}
          <div className="space-y-2 md:hidden">
            {list.data.map((a) => (
              <Card key={a.id} className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <Link to={`/automacoes/${a.id}`} className="min-w-0">
                    <p className="truncate font-medium">{a.name}</p>
                    <p className="mt-0.5 truncate text-xs text-muted">{triggerLabel(a.triggerType)}</p>
                  </Link>
                  <RowMenu a={a} canManage={canManage} onToggle={() => toggle.mutate(a)} onDuplicate={() => duplicate.mutate(a.id)} onDelete={() => setToDelete(a)} />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                  <Badge tone={STATUS_TONE[a.status]}>{STATUS_LABEL[a.status]}</Badge>
                  <span>{a.leads} leads</span>
                  <span>{a.runs} execuções</span>
                  <span>{a.completionRate == null ? "—" : `${a.completionRate}% concluídas`}</span>
                  <span>{a.lastRunAt ? formatRelative(a.lastRunAt) : "Nunca executada"}</span>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      <CreateDialog open={creating} onOpenChange={setCreating} />
      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Excluir automação?"
        description={
          toDelete?.active
            ? `"${toDelete.name}" tem ${toDelete.active} execuções em andamento. Elas serão canceladas e nenhuma mensagem pendente será enviada.`
            : `"${toDelete?.name}" será removida. O histórico das execuções continua nos relatórios.`
        }
        confirmLabel="Excluir"
        destructive
        loading={remove.isPending}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)}
      />
    </div>
  );
}

function RowMenu({ a, canManage, onToggle, onDuplicate, onDelete }: { a: AutomationSummary; canManage: boolean; onToggle: () => void; onDuplicate: () => void; onDelete: () => void }) {
  const navigate = useNavigate();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon" className="size-8" aria-label={`Ações de ${a.name}`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-48 rounded-xl border bg-surface p-1.5 shadow-xl">
          <DropdownMenu.Item className={menuItem} onSelect={() => navigate(`/automacoes/${a.id}`)}>
            <Pencil className="size-4 text-muted" /> Editar fluxo
          </DropdownMenu.Item>
          <DropdownMenu.Item className={menuItem} onSelect={onDuplicate}>
            <Copy className="size-4 text-muted" /> Duplicar
          </DropdownMenu.Item>
          {canManage && (
            <DropdownMenu.Item className={menuItem} onSelect={onToggle}>
              {a.status === "ACTIVE" ? <Pause className="size-4 text-muted" /> : <Play className="size-4 text-muted" />}
              {a.status === "ACTIVE" ? "Pausar" : "Ativar"}
            </DropdownMenu.Item>
          )}
          {canManage && (
            <>
              <DropdownMenu.Separator className="my-1 h-px bg-border" />
              <DropdownMenu.Item className={`${menuItem} text-danger data-[highlighted]:bg-danger/10`} onSelect={onDelete}>
                <Trash2 className="size-4" /> Excluir
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function CreateDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: () => api<AutomationDetail>("/api/automations", { method: "POST", body: { name, description: description || null } }),
    onSuccess: (a) => {
      void qc.invalidateQueries({ queryKey: ["automations", "list"] });
      onOpenChange(false);
      setName("");
      setDescription("");
      navigate(`/automacoes/${a.id}`);
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Nova automação"
      description="Ela começa como rascunho: nada é enviado até você ativar."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button loading={create.isPending} disabled={name.trim().length < 2} onClick={() => create.mutate()}>
            Criar e abrir o editor
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim().length >= 2) create.mutate();
        }}
      >
        <Field label="Nome" htmlFor="auto-name">
          <Input id="auto-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Boas-vindas para novos contatos" maxLength={120} />
        </Field>
        <Field label="Descrição (opcional)" htmlFor="auto-desc">
          <Input id="auto-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Para que serve este funil" maxLength={500} />
        </Field>
      </form>
    </Dialog>
  );
}
