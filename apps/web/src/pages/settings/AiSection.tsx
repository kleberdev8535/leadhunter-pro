import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthProvider";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input } from "@/components/ui/primitives";

interface AiStatus { configured: boolean; status: string; credentialHint: string | null; lastError: string | null }

export function AiSection() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const [apiKey, setApiKey] = useState("");
  const q = useQuery({ queryKey: ["integrations", "ai"], queryFn: () => api<AiStatus>("/api/integrations/ai") });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["integrations", "ai"] });
  const save = useMutation({
    mutationFn: () => api<AiStatus>("/api/integrations/ai", { method: "PUT", body: { apiKey: apiKey.trim() }, timeoutMs: 60_000 }),
    onSuccess: (s) => { setApiKey(""); refresh(); if (s.status === "VALID") toast.success("IA ligada"); else toast.error(s.lastError ?? "A chave não pôde ser confirmada"); },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({ mutationFn: () => api("/api/integrations/ai", { method: "DELETE" }), onSuccess: () => { toast.success("Chave removida"); refresh(); }, onError: (e) => toast.error(e.message) });
  const s = q.data;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Inteligência dos agentes (Claude)</CardTitle>
          <CardDescription>Faz os agentes entenderem qualquer pedido escrito e redigirem as mensagens. É paga por uso na sua conta da Anthropic.</CardDescription>
        </div>
        {s && <Badge tone={s.status === "VALID" ? "success" : s.status === "INVALID" ? "danger" : "neutral"}>{s.status === "VALID" ? "Ligada" : s.status === "INVALID" ? "Com problema" : s.configured ? "Salva" : "Desligada"}</Badge>}
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {s?.configured && <p>Chave salva <span className="font-mono">{s.credentialHint}</span></p>}
        {s?.lastError && <p className="text-danger">{s.lastError}</p>}
        <p className="text-xs text-muted">Nos pedidos aos agentes do escritório, são enviados à Anthropic só o texto do pedido, o serviço oferecido e sua mensagem padrão. Nas automações com módulos de IA (agentes conversacionais e classificação de intenção), são enviados também o histórico recente da conversa com o lead, os dados dele no CRM e a base de conhecimento do agente. Sem esses módulos ativos, nenhuma conversa é enviada.</p>
        {me?.role !== "MEMBER" && (
          <form className="grid max-w-xl gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <Field label={s?.configured ? "Trocar a chave" : "Chave da API"} htmlFor="ai-key" hint={<a className="text-xs text-primary underline" href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">Criar chave</a>}>
              <Input id="ai-key" type="password" autoComplete="off" placeholder="sk-ant-…" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" disabled={apiKey.trim().length < 20} loading={save.isPending}>Salvar e testar</Button>
              {s?.configured && <Button type="button" variant="secondary" loading={remove.isPending} onClick={() => remove.mutate()}>Remover</Button>}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
