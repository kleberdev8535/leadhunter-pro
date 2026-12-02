import express, { Router } from "express";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { badRequest } from "../lib/errors.js";
import { authOf, requireAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import * as media from "./media.service.js";

const id = z.object({ id: z.string().uuid() });
const listQuery = z.object({
  kind: z.enum(["IMAGE", "AUDIO", "VIDEO", "DOCUMENT"]).optional(),
  folderId: z.union([z.string().uuid(), z.literal("none")]).optional(),
  search: z.string().trim().max(100).optional(),
});
const uploadQuery = z.object({ name: z.string().trim().min(1).max(200), folderId: z.string().uuid().optional() });
const updateBody = z.object({ name: z.string().trim().min(1).max(200).optional(), folderId: z.string().uuid().nullable().optional() });
const folderBody = z.object({ name: z.string().trim().min(1, "Dê um nome à pasta").max(80) });

export const mediaRouter = Router();
mediaRouter.use(requireAuth);

mediaRouter.get("/", validate(listQuery, "query"), async (req, res) => {
  res.json(await media.listMedia(authOf(req).organizationId, req.query as z.infer<typeof listQuery>));
});

/** Upload em corpo binário (Content-Type = tipo do arquivo). O nome vai na query string. */
mediaRouter.post("/", express.raw({ type: () => true, limit: media.MAX_UPLOAD_BYTES }), validate(uploadQuery, "query"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  if (!Buffer.isBuffer(req.body)) throw badRequest("Envie o arquivo no corpo da requisição.");
  const q = req.query as z.infer<typeof uploadQuery>;
  const asset = await media.uploadMedia(organizationId, userId, { name: q.name, folderId: q.folderId, mimeType: req.get("content-type") ?? "", data: req.body });
  await audit({ action: "media.upload", organizationId, userId, entity: "MediaAsset", entityId: asset.id, metadata: { kind: asset.kind, sizeBytes: asset.sizeBytes }, req });
  res.status(201).json(asset);
});

mediaRouter.get("/folders", async (req, res) => {
  const folders = await media.listFolders(authOf(req).organizationId);
  res.json(folders.map((f) => ({ id: f.id, name: f.name, count: f._count.assets })));
});
mediaRouter.post("/folders", validate(folderBody), async (req, res) => {
  res.status(201).json(await media.createFolder(authOf(req).organizationId, req.body.name));
});
mediaRouter.patch("/folders/:id", validate(id, "params"), validate(folderBody), async (req, res) => {
  await media.renameFolder(authOf(req).organizationId, req.params.id as string, req.body.name);
  res.status(204).end();
});
mediaRouter.delete("/folders/:id", validate(id, "params"), async (req, res) => {
  await media.deleteFolder(authOf(req).organizationId, req.params.id as string);
  res.status(204).end();
});

mediaRouter.get("/:id/content", validate(id, "params"), async (req, res) => {
  const { asset, data } = await media.readMedia(authOf(req).organizationId, req.params.id as string);
  res.setHeader("Content-Type", asset.mimeType);
  res.setHeader("Content-Length", String(data.length));
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(asset.name)}"`);
  res.end(data);
});

mediaRouter.get("/:id/usage", validate(id, "params"), async (req, res) => {
  res.json(await media.mediaUsage(authOf(req).organizationId, req.params.id as string));
});

mediaRouter.patch("/:id", validate(id, "params"), validate(updateBody), async (req, res) => {
  res.json(await media.updateMedia(authOf(req).organizationId, req.params.id as string, req.body));
});

mediaRouter.delete("/:id", validate(id, "params"), async (req, res) => {
  const { organizationId, userId } = authOf(req);
  await media.deleteMedia(organizationId, req.params.id as string);
  await audit({ action: "media.delete", organizationId, userId, entity: "MediaAsset", entityId: req.params.id as string, req });
  res.status(204).end();
});
