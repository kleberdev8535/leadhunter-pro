import { useRef, useState, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DropdownMenu } from "radix-ui";
import { toast } from "sonner";
import { Check, FileText, Folder, FolderPlus, Image as ImageIcon, Loader2, Mic, MoreHorizontal, Pencil, Search, Trash2, Upload, Video } from "lucide-react";
import { api } from "@/lib/api";
import { useAuth } from "@/auth/AuthProvider";
import { cn, formatRelative } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, Field, Input, Skeleton } from "@/components/ui/primitives";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/states";
import { AutomationsHeader } from "./AutomationsHeader";
import { ACCEPT, ACCEPT_ALL, forgetMedia, MEDIA_KIND_LABEL, uploadMedia, useMediaUrl } from "./media";
import { formatBytes, type MediaAsset, type MediaKind } from "./types";

interface FolderRow {
  id: string;
  name: string;
  _count: { assets: number };
}

const KIND_ICON: Record<MediaKind, typeof ImageIcon> = { IMAGE: ImageIcon, AUDIO: Mic, VIDEO: Video, DOCUMENT: FileText };
const menuItem = "flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-surface-muted";

/** Pré-visualização: imagem, player de áudio, vídeo ou ícone de documento. */
export function MediaPreview({ asset, compact }: { asset: MediaAsset; compact?: boolean }) {
  const needsFile = asset.kind !== "DOCUMENT";
  const { url, error } = useMediaUrl(asset.id, needsFile);
  const Icon = KIND_ICON[asset.kind];
  const box = cn("flex w-full items-center justify-center overflow-hidden rounded-lg bg-surface-muted", compact ? "h-24" : "h-36");
  if (!needsFile || error)
    return (
      <div className={box}>
        <Icon className="size-8 text-muted" />
      </div>
    );
  if (!url)
    return (
      <div className={box}>
        <Loader2 className="size-5 animate-spin text-muted" />
      </div>
    );
  if (asset.kind === "IMAGE") return <img src={url} alt={asset.name} className={cn(box, "object-cover")} />;
  if (asset.kind === "VIDEO") return <video src={url} controls preload="metadata" className={cn(box, "bg-black object-contain")} />;
  return (
    <div className={cn(box, "flex-col gap-2 px-2")}>
      <Mic className="size-6 text-muted" />
      <audio src={url} controls preload="metadata" className="h-8 w-full" />
    </div>
  );
}

export function MediaLibraryPage() {
  const { me } = useAuth();
  const canManage = me?.role === "OWNER" || me?.role === "ADMIN";
  const qc = useQueryClient();
  const [folderId, setFolderId] = useState<string>("");
  const [kind, setKind] = useState<string>("");
  const [search, setSearch] = useState("");
  const [renaming, setRenaming] = useState<MediaAsset | null>(null);
  const [toDelete, setToDelete] = useState<MediaAsset | null>(null);
  const [folderDialog, setFolderDialog] = useState<{ id?: string; name: string } | null>(null);
  const [folderToDelete, setFolderToDelete] = useState<FolderRow | null>(null);

  const folders = useQuery({ queryKey: ["media", "folders"], queryFn: () => api<FolderRow[]>("/api/media/folders") });
  const qs = new URLSearchParams();
  if (folderId) qs.set("folderId", folderId);
  if (kind) qs.set("kind", kind);
  if (search.trim()) qs.set("search", search.trim());
  const assets = useQuery({ queryKey: ["media", "list", qs.toString()], queryFn: () => api<MediaAsset[]>(`/api/media?${qs}`), placeholderData: (p) => p });
  const usage = useQuery({ queryKey: ["media", "usage", toDelete?.id], queryFn: () => api<{ id: string; name: string }[]>(`/api/media/${toDelete!.id}/usage`), enabled: !!toDelete });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["media"] });
    void qc.invalidateQueries({ queryKey: ["automations", "options"] });
  };

  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/media/${id}`, { method: "DELETE" }),
    onSuccess: (_d, id) => {
      forgetMedia(id);
      setToDelete(null);
      toast.success("Arquivo excluído.");
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const move = useMutation({
    mutationFn: ({ id, folder }: { id: string; folder: string | null }) => api(`/api/media/${id}`, { method: "PATCH", body: { folderId: folder } }),
    onSuccess: () => {
      toast.success("Arquivo movido.");
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const saveFolder = useMutation({
    mutationFn: (f: { id?: string; name: string }) => (f.id ? api(`/api/media/folders/${f.id}`, { method: "PATCH", body: { name: f.name } }) : api("/api/media/folders", { method: "POST", body: { name: f.name } })),
    onSuccess: () => {
      setFolderDialog(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const deleteFolder = useMutation({
    mutationFn: (id: string) => api(`/api/media/folders/${id}`, { method: "DELETE" }),
    onSuccess: (_d, id) => {
      if (folderId === id) setFolderId("");
      setFolderToDelete(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  const folderList = folders.data ?? [];

  return (
    <div>
      <AutomationsHeader
        title="Biblioteca de mídia"
        description="Imagens, áudios, vídeos e documentos usados nas automações e pelos agentes de IA."
        actions={<UploadButton folderId={folderId && folderId !== "none" ? folderId : null} onDone={refresh} />}
      />

      <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
        <aside className="space-y-1">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Pastas</p>
            <Button variant="ghost" size="icon" className="size-7" aria-label="Nova pasta" onClick={() => setFolderDialog({ name: "" })}>
              <FolderPlus />
            </Button>
          </div>
          <div className="flex gap-1 overflow-x-auto lg:flex-col">
            {[
              { id: "", name: "Todos os arquivos" },
              { id: "none", name: "Sem pasta" },
            ].map((f) => (
              <button
                key={f.id || "all"}
                type="button"
                onClick={() => setFolderId(f.id)}
                className={cn("flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm", folderId === f.id ? "bg-primary-soft text-primary" : "text-muted hover:bg-surface-muted")}
              >
                <Folder className="size-4" /> {f.name}
              </button>
            ))}
            {folderList.map((f) => (
              <div key={f.id} className={cn("group flex items-center rounded-lg", folderId === f.id ? "bg-primary-soft text-primary" : "text-muted hover:bg-surface-muted")}>
                <button type="button" onClick={() => setFolderId(f.id)} className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap px-2.5 py-1.5 text-left text-sm">
                  <Folder className="size-4 shrink-0" /> <span className="truncate">{f.name}</span>
                  <span className="ml-auto text-xs opacity-70">{f._count.assets}</span>
                </button>
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button type="button" className="px-1.5 py-1.5 opacity-60 hover:opacity-100" aria-label={`Ações da pasta ${f.name}`}>
                      <MoreHorizontal className="size-4" />
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content align="end" className="z-50 min-w-40 rounded-xl border bg-surface p-1.5 shadow-xl">
                      <DropdownMenu.Item className={menuItem} onSelect={() => setFolderDialog({ id: f.id, name: f.name })}>
                        <Pencil className="size-4 text-muted" /> Renomear
                      </DropdownMenu.Item>
                      <DropdownMenu.Item className={`${menuItem} text-danger`} onSelect={() => setFolderToDelete(f)}>
                        <Trash2 className="size-4" /> Excluir pasta
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </div>
            ))}
          </div>
        </aside>

        <section>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <div className="relative min-w-56 flex-1">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar pelo nome" className="h-9 pl-9" aria-label="Buscar arquivos" />
            </div>
            <div className="flex gap-1 rounded-lg border bg-surface p-0.5">
              {["", "IMAGE", "AUDIO", "VIDEO", "DOCUMENT"].map((k) => (
                <button key={k || "all"} type="button" onClick={() => setKind(k)} className={cn("rounded-md px-2.5 py-1 text-xs font-medium", kind === k ? "bg-surface-muted text-foreground" : "text-muted hover:text-foreground")}>
                  {k ? MEDIA_KIND_LABEL[k] : "Todos"}
                </button>
              ))}
            </div>
          </div>

          <DropZone folderId={folderId && folderId !== "none" ? folderId : null} onDone={refresh}>
            {assets.isLoading ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {Array.from({ length: 8 }, (_, i) => (
                  <Skeleton key={i} className="h-52" />
                ))}
              </div>
            ) : assets.isError ? (
              <ErrorState message={assets.error.message} onRetry={() => void assets.refetch()} />
            ) : !assets.data?.length ? (
              <Card>
                <EmptyState icon={Upload} title={search || kind ? "Nada encontrado" : "Biblioteca vazia"} description="Arraste arquivos para cá ou use o botão Enviar arquivos. Imagens até 5 MB; áudio, vídeo e documentos até 16 MB." />
              </Card>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {assets.data.map((a) => (
                  <Card key={a.id} className="overflow-hidden p-2">
                    <MediaPreview asset={a} />
                    <div className="flex items-start gap-1 px-1 pt-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium" title={a.name}>
                          {a.name}
                        </p>
                        <p className="text-[11px] text-muted">
                          {MEDIA_KIND_LABEL[a.kind]} · {formatBytes(a.sizeBytes)}
                          {a.createdAt ? ` · ${formatRelative(a.createdAt)}` : ""}
                        </p>
                      </div>
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger asChild>
                          <Button variant="ghost" size="icon" className="size-7" aria-label={`Ações de ${a.name}`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content align="end" className="z-50 min-w-48 rounded-xl border bg-surface p-1.5 shadow-xl">
                            <DropdownMenu.Item className={menuItem} onSelect={() => setRenaming(a)}>
                              <Pencil className="size-4 text-muted" /> Renomear
                            </DropdownMenu.Item>
                            <DropdownMenu.Sub>
                              <DropdownMenu.SubTrigger className={menuItem}>
                                <Folder className="size-4 text-muted" /> Mover para
                              </DropdownMenu.SubTrigger>
                              <DropdownMenu.Portal>
                                <DropdownMenu.SubContent className="z-50 min-w-40 rounded-xl border bg-surface p-1.5 shadow-xl">
                                  <DropdownMenu.Item className={menuItem} onSelect={() => move.mutate({ id: a.id, folder: null })}>
                                    {!a.folderId && <Check className="size-4" />} Sem pasta
                                  </DropdownMenu.Item>
                                  {folderList.map((f) => (
                                    <DropdownMenu.Item key={f.id} className={menuItem} onSelect={() => move.mutate({ id: a.id, folder: f.id })}>
                                      {a.folderId === f.id && <Check className="size-4" />} {f.name}
                                    </DropdownMenu.Item>
                                  ))}
                                </DropdownMenu.SubContent>
                              </DropdownMenu.Portal>
                            </DropdownMenu.Sub>
                            {canManage && (
                              <DropdownMenu.Item className={`${menuItem} text-danger`} onSelect={() => setToDelete(a)}>
                                <Trash2 className="size-4" /> Excluir
                              </DropdownMenu.Item>
                            )}
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </DropZone>
        </section>
      </div>

      <RenameDialog asset={renaming} onClose={() => setRenaming(null)} onDone={refresh} />
      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Excluir arquivo?"
        description={
          usage.isLoading
            ? "Verificando onde o arquivo é usado…"
            : usage.data?.length
              ? `Este arquivo é usado em: ${usage.data.map((u) => u.name).join(", ")}. Essas automações vão falhar no módulo que o envia até você trocar o arquivo.`
              : `"${toDelete?.name}" não é usado em nenhuma automação.`
        }
        confirmLabel="Excluir"
        destructive
        loading={remove.isPending}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)}
      />
      <Dialog
        open={!!folderDialog}
        onOpenChange={(o) => !o && setFolderDialog(null)}
        title={folderDialog?.id ? "Renomear pasta" : "Nova pasta"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setFolderDialog(null)}>
              Cancelar
            </Button>
            <Button loading={saveFolder.isPending} disabled={!folderDialog?.name.trim()} onClick={() => folderDialog && saveFolder.mutate(folderDialog)}>
              Salvar
            </Button>
          </>
        }
      >
        <Field label="Nome da pasta" htmlFor="folder-name">
          <Input id="folder-name" autoFocus maxLength={80} value={folderDialog?.name ?? ""} onChange={(e) => setFolderDialog((f) => f && { ...f, name: e.target.value })} />
        </Field>
      </Dialog>
      <ConfirmDialog
        open={!!folderToDelete}
        onOpenChange={(o) => !o && setFolderToDelete(null)}
        title="Excluir pasta?"
        description={`Os ${folderToDelete?._count.assets ?? 0} arquivos da pasta "${folderToDelete?.name}" não são apagados: eles vão para "Sem pasta".`}
        confirmLabel="Excluir pasta"
        destructive
        loading={deleteFolder.isPending}
        onConfirm={() => folderToDelete && deleteFolder.mutate(folderToDelete.id)}
      />
    </div>
  );
}

async function uploadAll(files: File[], folderId: string | null) {
  let ok = 0;
  const uploaded: MediaAsset[] = [];
  for (const f of files) {
    try {
      uploaded.push(await uploadMedia(f, folderId));
      ok++;
    } catch (e) {
      toast.error(`${f.name}: ${(e as Error).message}`);
    }
  }
  if (ok) toast.success(ok === 1 ? "Arquivo enviado." : `${ok} arquivos enviados.`);
  return uploaded;
}

export function UploadButton({ folderId, onDone, accept = ACCEPT_ALL, label = "Enviar arquivos", multiple = true }: { folderId?: string | null; onDone: (assets: MediaAsset[]) => void; accept?: string; label?: string; multiple?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        accept={accept}
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (!files.length) return;
          setBusy(true);
          const up = await uploadAll(files, folderId ?? null);
          setBusy(false);
          onDone(up);
        }}
      />
      <Button type="button" loading={busy} onClick={() => input.current?.click()}>
        <Upload /> {label}
      </Button>
    </>
  );
}

function DropZone({ folderId, onDone, children }: { folderId: string | null; onDone: () => void; children: React.ReactNode }) {
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;
    setBusy(true);
    await uploadAll(files, folderId);
    setBusy(false);
    onDone();
  };
  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={cn("relative rounded-xl", over && "ring-2 ring-primary ring-offset-4 ring-offset-background")}
    >
      {children}
      {(over || busy) && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-background/70 text-sm font-medium">
          {busy ? <Loader2 className="size-5 animate-spin text-primary" /> : "Solte para enviar"}
        </div>
      )}
    </div>
  );
}

function RenameDialog({ asset, onClose, onDone }: { asset: MediaAsset | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [lastId, setLastId] = useState<string | null>(null);
  if (asset && asset.id !== lastId) {
    setLastId(asset.id);
    setName(asset.name);
  }
  const save = useMutation({
    mutationFn: () => api(`/api/media/${asset!.id}`, { method: "PATCH", body: { name } }),
    onSuccess: () => {
      onClose();
      onDone();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open={!!asset}
      onOpenChange={(o) => !o && onClose()}
      title="Renomear arquivo"
      description="O nome aparece para a equipe e para os agentes de IA quando escolhem um material."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            Salvar
          </Button>
        </>
      }
    >
      <Field label="Nome" htmlFor="media-name">
        <Input id="media-name" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </Field>
    </Dialog>
  );
}

export { ACCEPT };
