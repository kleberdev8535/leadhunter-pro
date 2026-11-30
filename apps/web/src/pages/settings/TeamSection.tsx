import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { KeyRound, Trash2, UserPlus } from "lucide-react";
import { useAuth } from "@/auth/AuthProvider";
import { ApiError, api } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Skeleton } from "@/components/ui/primitives";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/states";

interface Member { id: string; name: string; email: string; role: "OWNER" | "ADMIN" | "MEMBER"; lastLoginAt: string | null }
const ROLE = { OWNER: "Dono", ADMIN: "Administrador", MEMBER: "Vendedor" } as const;
const selectCls = "h-10 w-full rounded-lg border bg-surface px-3 text-sm shadow-xs focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15";
const EMPTY = { name: "", email: "", password: "", role: "MEMBER" };
const message = (e: Error) => (e instanceof ApiError && e.details?.[0]?.message) || e.message;

export function TeamSection() {
  const { me } = useAuth();
  const owner = me?.role === "OWNER";
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["members"] });
  const onError = (e: Error) => void toast.error(message(e));
  const members = useQuery({ queryKey: ["members"], queryFn: () => api<Member[]>("/api/members") });
  const [form, setForm] = useState(EMPTY);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [resetting, setResetting] = useState<Member | null>(null);
  const [newPassword, setNewPassword] = useState("");

  const add = useMutation({
    mutationFn: () => api("/api/members", { method: "POST", body: form }),
    onSuccess: () => { toast.success("Pessoa adicionada. Ela já pode entrar com o email e a senha que você definiu."); setForm(EMPTY); refresh(); },
    onError,
  });
  const change = useMutation({
    mutationFn: (v: { id: string; role?: string; password?: string }) => api(`/api/members/${v.id}`, { method: "PATCH", body: { role: v.role, password: v.password } }),
    onSuccess: (_r, v) => { toast.success(v.password ? "Senha trocada" : "Permissão alterada"); setResetting(null); setNewPassword(""); refresh(); },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/members/${id}`, { method: "DELETE" }),
    onSuccess: () => { toast.success("Acesso removido"); setRemoving(null); refresh(); },
    onError,
  });

  return (
    <>
      <Card>
        <CardHeader><div><CardTitle>Equipe</CardTitle><CardDescription>Todos veem os mesmos leads e conversas e enviam pelo mesmo WhatsApp.</CardDescription></div></CardHeader>
        <CardContent>
          {members.isPending ? <Skeleton className="h-24" /> : members.isError ? <ErrorState message={members.error.message} onRetry={() => void members.refetch()} /> : (
            <ul className="divide-y">
              {members.data.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate font-medium">{m.name}{m.id === me?.user.id && " (você)"}</p>
                    <p className="truncate text-xs text-muted">{m.email} · {m.lastLoginAt ? `último acesso ${formatDateTime(m.lastLoginAt)}` : "ainda não entrou"}</p>
                  </div>
                  {owner && m.role !== "OWNER" ? (
                    <div className="flex items-center gap-2">
                      <select aria-label={`Permissão de ${m.name}`} className={selectCls} value={m.role} disabled={change.isPending} onChange={(e) => change.mutate({ id: m.id, role: e.target.value })}>
                        <option value="MEMBER">Vendedor</option>
                        <option value="ADMIN">Administrador</option>
                      </select>
                      <Button size="sm" variant="secondary" aria-label={`Trocar senha de ${m.name}`} onClick={() => setResetting(m)}><KeyRound /></Button>
                      <Button size="sm" variant="secondary" aria-label={`Remover ${m.name}`} onClick={() => setRemoving(m)}><Trash2 /></Button>
                    </div>
                  ) : <Badge>{ROLE[m.role]}</Badge>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {owner && (
        <Card>
          <CardHeader><div><CardTitle>Adicionar pessoa</CardTitle><CardDescription>Defina uma senha inicial e passe para a pessoa. Ela pode trocar em Configurações → Perfil.</CardDescription></div></CardHeader>
          <CardContent>
            <form className="grid max-w-xl gap-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
              <Field label="Nome" htmlFor="m-name"><Input id="m-name" required minLength={2} maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Email" htmlFor="m-email"><Input id="m-email" type="email" required autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Senha inicial" htmlFor="m-pass" hint={<span className="text-xs text-muted">8+ caracteres, letras e números</span>}><Input id="m-pass" type="password" required minLength={8} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
              <Field label="Permissão" htmlFor="m-role">
                <select id="m-role" className={selectCls} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                  <option value="MEMBER">Vendedor: busca, envia e atende</option>
                  <option value="ADMIN">Administrador: também altera chaves, WhatsApp e limites</option>
                </select>
              </Field>
              <div><Button type="submit" loading={add.isPending}><UserPlus /> Adicionar</Button></div>
            </form>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!resetting} onOpenChange={(o) => { if (!o) { setResetting(null); setNewPassword(""); } }} title={`Nova senha para ${resetting?.name ?? ""}`} description="A pessoa será desconectada e entrará com a nova senha.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (resetting) change.mutate({ id: resetting.id, password: newPassword }); }}>
          <Input type="password" aria-label="Nova senha" required minLength={8} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          <Button type="submit" loading={change.isPending}>Trocar senha</Button>
        </form>
      </Dialog>
      <ConfirmDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title={`Remover ${removing?.name ?? ""}?`} description="A pessoa perde o acesso na hora. Os leads e as conversas continuam aqui." confirmLabel="Remover" destructive loading={remove.isPending} onConfirm={() => removing && remove.mutate(removing.id)} />
    </>
  );
}
