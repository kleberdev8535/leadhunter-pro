import { useEffect, useState } from "react";
import { API_BASE, ApiError, getAccessToken, refreshSession } from "@/lib/api";
import type { MediaAsset } from "./types";

/** Requisição autenticada que não é JSON (upload binário e download do arquivo). */
async function rawFetch(path: string, init: RequestInit, retried = false): Promise<Response> {
  const token = getAccessToken();
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: { "x-lh-client": "web", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers },
  }).catch(() => {
    throw new ApiError(0, "NETWORK", "Sem conexão com o servidor.");
  });
  if (res.status === 401 && !retried && (await refreshSession())) return rawFetch(path, init, true);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, body?.error?.code ?? "HTTP_ERROR", body?.error?.message ?? `Erro ${res.status}`);
  }
  return res;
}

export async function uploadMedia(file: File, folderId?: string | null): Promise<MediaAsset> {
  const qs = new URLSearchParams({ name: file.name });
  if (folderId) qs.set("folderId", folderId);
  const res = await rawFetch(`/api/media?${qs}`, { method: "POST", body: file, headers: { "Content-Type": file.type || "application/octet-stream" } });
  return (await res.json()) as MediaAsset;
}

/** Cache de URLs locais: o mesmo arquivo não é baixado de novo ao reabrir a biblioteca. */
const cache = new Map<string, Promise<string>>();

export function mediaUrl(id: string) {
  let p = cache.get(id);
  if (!p) {
    p = rawFetch(`/api/media/${id}/content`, {})
      .then((r) => r.blob())
      .then((b) => URL.createObjectURL(b));
    p.catch(() => cache.delete(id));
    cache.set(id, p);
  }
  return p;
}

export function forgetMedia(id: string) {
  const p = cache.get(id);
  cache.delete(id);
  void p?.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
}

/** URL de pré-visualização do arquivo (o conteúdo exige login, então não dá para usar o link direto). */
export function useMediaUrl(id: string | null | undefined, enabled = true) {
  const [state, setState] = useState<{ url: string | null; error: boolean }>({ url: null, error: false });
  useEffect(() => {
    if (!id || !enabled) return;
    let alive = true;
    setState({ url: null, error: false });
    mediaUrl(id).then(
      (url) => alive && setState({ url, error: false }),
      () => alive && setState({ url: null, error: true }),
    );
    return () => {
      alive = false;
    };
  }, [id, enabled]);
  return state;
}

export const MEDIA_KIND_LABEL: Record<string, string> = { IMAGE: "Imagem", AUDIO: "Áudio", VIDEO: "Vídeo", DOCUMENT: "Documento" };
export const ACCEPT: Record<string, string> = {
  IMAGE: "image/jpeg,image/png,image/webp",
  AUDIO: "audio/ogg,audio/mpeg,audio/mp4,audio/aac,audio/x-m4a,audio/amr,audio/opus,audio/webm,.m4a,.opus",
  VIDEO: "video/mp4,video/3gpp",
  DOCUMENT: ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip",
};
export const ACCEPT_ALL = Object.values(ACCEPT).join(",");
