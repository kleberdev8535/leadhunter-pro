import { prisma } from "../lib/prisma.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import type { MediaKind } from "../automations/catalog.js";

/**
 * Biblioteca de mídia. O projeto não tem serviço de arquivos (S3/R2) e o disco do Render é apagado a
 * cada deploy, então o conteúdo fica no Postgres (storage = "db"), com limite por arquivo. A interface
 * MediaStorage permite trocar por um armazenamento externo sem mudar quem usa os arquivos.
 */
export interface MediaStorage {
  readonly name: string;
  put(input: { organizationId: string; assetId: string; data: Buffer; mimeType: string }): Promise<{ storageKey: string | null; inline: Buffer | null }>;
  get(asset: { storageKey: string | null; data: Uint8Array | null }): Promise<Buffer>;
}

const dbStorage: MediaStorage = {
  name: "db",
  async put({ data }) {
    return { storageKey: null, inline: data };
  },
  async get({ data }) {
    if (!data) throw new AppError(410, "MEDIA_GONE", "O conteúdo deste arquivo não está mais disponível.");
    return Buffer.from(data);
  },
};
const storage: MediaStorage = dbStorage;

/** Formatos aceitos pelo WhatsApp por tipo de mídia, com o tamanho máximo (em MB). */
const RULES: Record<MediaKind, { mimes: RegExp; maxMb: number; label: string }> = {
  IMAGE: { mimes: /^image\/(jpeg|png|webp)$/, maxMb: 5, label: "imagem (JPG, PNG ou WEBP)" },
  AUDIO: { mimes: /^audio\/(ogg|mpeg|mp4|aac|amr|x-m4a|m4a|opus|webm)(;.*)?$/, maxMb: 16, label: "áudio (OGG, MP3, M4A ou AAC)" },
  VIDEO: { mimes: /^video\/(mp4|3gpp)$/, maxMb: 16, label: "vídeo (MP4 ou 3GP)" },
  DOCUMENT: {
    mimes: /^(application\/(pdf|msword|vnd\.openxmlformats-officedocument\.[\w.]+|vnd\.ms-excel|vnd\.ms-powerpoint|zip)|text\/(plain|csv))$/,
    maxMb: 16,
    label: "documento (PDF, Word, Excel, PowerPoint, TXT, CSV ou ZIP)",
  },
};
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;

export function kindForMime(mime: string): MediaKind | null {
  const m = mime.toLowerCase();
  return (Object.entries(RULES).find(([, r]) => r.mimes.test(m))?.[0] as MediaKind | undefined) ?? null;
}

const summary = {
  id: true,
  name: true,
  kind: true,
  mimeType: true,
  sizeBytes: true,
  folderId: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function listMedia(organizationId: string, q: { kind?: string; folderId?: string; search?: string }) {
  return prisma.mediaAsset.findMany({
    where: {
      organizationId,
      deletedAt: null,
      kind: q.kind || undefined,
      folderId: q.folderId === "none" ? null : q.folderId || undefined,
      name: q.search ? { contains: q.search, mode: "insensitive" } : undefined,
    },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: summary,
  });
}

export async function uploadMedia(organizationId: string, userId: string, input: { name: string; mimeType: string; data: Buffer; folderId?: string | null }) {
  const mime = input.mimeType.split(";")[0]!.trim().toLowerCase();
  const kind = kindForMime(input.mimeType);
  if (!kind) throw badRequest("Formato não aceito. Envie imagem (JPG, PNG, WEBP), áudio (OGG, MP3, M4A), vídeo (MP4) ou documento (PDF, Office, TXT).");
  const rule = RULES[kind];
  if (input.data.length === 0) throw badRequest("O arquivo está vazio.");
  if (input.data.length > rule.maxMb * 1024 * 1024) throw new AppError(413, "TOO_LARGE", `O WhatsApp aceita ${rule.label} de até ${rule.maxMb} MB.`);
  if (input.folderId) await assertFolder(organizationId, input.folderId);
  const name = input.name.trim().slice(0, 200) || "arquivo";
  const asset = await prisma.mediaAsset.create({
    data: { organizationId, createdById: userId, folderId: input.folderId ?? null, name, kind, mimeType: mime, sizeBytes: input.data.length, storage: storage.name },
    select: { id: true },
  });
  const stored = await storage.put({ organizationId, assetId: asset.id, data: input.data, mimeType: mime });
  return prisma.mediaAsset.update({ where: { id: asset.id }, data: { storageKey: stored.storageKey, data: stored.inline ? new Uint8Array(stored.inline) : null }, select: summary });
}

/** Conteúdo do arquivo, sempre filtrado pela organização (controle de acesso). */
export async function readMedia(organizationId: string, id: string) {
  const asset = await prisma.mediaAsset.findFirst({ where: { id, organizationId, deletedAt: null } });
  if (!asset) throw notFound("Arquivo não encontrado");
  return { asset, data: await storage.get(asset) };
}

export async function updateMedia(organizationId: string, id: string, input: { name?: string; folderId?: string | null }) {
  const asset = await prisma.mediaAsset.findFirst({ where: { id, organizationId, deletedAt: null }, select: { id: true } });
  if (!asset) throw notFound("Arquivo não encontrado");
  if (input.folderId) await assertFolder(organizationId, input.folderId);
  return prisma.mediaAsset.update({ where: { id }, data: { name: input.name?.trim().slice(0, 200), folderId: input.folderId }, select: summary });
}

/** Exclusão lógica. Automações publicadas que usam o arquivo param de enviá-lo e mostram o erro. */
export async function deleteMedia(organizationId: string, id: string) {
  const { count } = await prisma.mediaAsset.updateMany({ where: { id, organizationId, deletedAt: null }, data: { deletedAt: new Date(), data: null } });
  if (!count) throw notFound("Arquivo não encontrado");
}

/** Automações (rascunho ou publicadas) que usam o arquivo: mostradas antes de excluir. */
export async function mediaUsage(organizationId: string, id: string) {
  const automations = await prisma.automation.findMany({ where: { organizationId, deletedAt: null }, select: { id: true, name: true, draftGraph: true } });
  return automations.filter((a) => JSON.stringify(a.draftGraph).includes(id)).map(({ id: aid, name }) => ({ id: aid, name }));
}

async function assertFolder(organizationId: string, folderId: string) {
  const f = await prisma.mediaFolder.findFirst({ where: { id: folderId, organizationId } });
  if (!f) throw badRequest("Pasta inválida");
}

export const listFolders = (organizationId: string) =>
  prisma.mediaFolder.findMany({ where: { organizationId }, orderBy: { name: "asc" }, select: { id: true, name: true, _count: { select: { assets: { where: { deletedAt: null } } } } } });

export async function createFolder(organizationId: string, name: string) {
  try {
    return await prisma.mediaFolder.create({ data: { organizationId, name: name.trim() }, select: { id: true, name: true } });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") throw conflict("Já existe uma pasta com este nome");
    throw err;
  }
}

export async function renameFolder(organizationId: string, id: string, name: string) {
  const { count } = await prisma.mediaFolder.updateMany({ where: { id, organizationId }, data: { name: name.trim() } }).catch((err) => {
    if ((err as { code?: string }).code === "P2002") throw conflict("Já existe uma pasta com este nome");
    throw err;
  });
  if (!count) throw notFound("Pasta não encontrada");
}

/** Os arquivos da pasta excluída voltam para "Sem pasta". */
export async function deleteFolder(organizationId: string, id: string) {
  const { count } = await prisma.mediaFolder.deleteMany({ where: { id, organizationId } });
  if (!count) throw notFound("Pasta não encontrada");
}
