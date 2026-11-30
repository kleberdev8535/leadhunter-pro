import { Router } from "express";
import { z } from "zod";
import { audit } from "../../lib/audit.js";
import { conflict, notFound } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { authOf, requireAuth, requireRole } from "../../middleware/auth.js";
import { validate } from "../../middleware/validate.js";
import { officeEvents } from "../../office/events/office-events.js";
import { password, registerSchema } from "../auth/auth.schemas.js";
import { hashPassword } from "../auth/auth.service.js";

const role = z.enum(["ADMIN", "MEMBER"]);
const createBody = registerSchema.pick({ name: true, email: true, password: true }).extend({ role: role.default("MEMBER") });
const patchBody = z.object({ role: role.optional(), password: password.optional() }).refine((b) => b.role || b.password, "Nada para alterar");
const params = z.object({ userId: z.string().uuid() });

export const membersRouter = Router();
membersRouter.use(requireAuth);

membersRouter.get("/", requireRole("OWNER", "ADMIN"), async (req, res) => {
  const rows = await prisma.membership.findMany({
    where: { organizationId: authOf(req).organizationId },
    orderBy: { createdAt: "asc" },
    select: { role: true, user: { select: { id: true, name: true, email: true, lastLoginAt: true } } },
  });
  res.json(rows.map(({ user, role }) => ({ role, ...user })));
});

membersRouter.post("/", requireRole("OWNER"), validate(createBody), async (req, res) => {
  const { organizationId, userId: by } = authOf(req);
  const b = req.body as z.infer<typeof createBody>;
  const passwordHash = await hashPassword(b.password);
  const userId = await prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({ where: { email: b.email }, include: { _count: { select: { memberships: true } } } });
    // Só a empresa que removeu a pessoa pode trazê-la de volta: ninguém assume a conta de outra empresa.
    const formerMember =
      existing && existing._count.memberships === 0 && !existing.deletedAt &&
      (await tx.auditLog.findFirst({ where: { organizationId, action: "member.removed", entityId: existing.id }, select: { id: true } }));
    if (existing && !formerMember) throw conflict("Este email já tem uma conta no sistema. Use outro email.");
    const user = existing
      ? await tx.user.update({ where: { id: existing.id }, data: { name: b.name, passwordHash, failedLoginCount: 0, lockedUntil: null } })
      : await tx.user.create({ data: { name: b.name, email: b.email, passwordHash } });
    await tx.membership.create({ data: { userId: user.id, organizationId, role: b.role } });
    return user.id;
  });
  await audit({ action: "member.added", organizationId, userId: by, entity: "User", entityId: userId, metadata: { role: b.role }, req });
  res.status(201).json({ id: userId });
});

/** O dono nunca é alterado por aqui. */
async function findManageable(organizationId: string, userId: string) {
  const m = await prisma.membership.findFirst({ where: { organizationId, userId, role: { not: "OWNER" } } });
  if (!m) throw notFound("Pessoa não encontrada na equipe");
  return m;
}

membersRouter.patch("/:userId", requireRole("OWNER"), validate(params, "params"), validate(patchBody), async (req, res) => {
  const { organizationId, userId: by } = authOf(req);
  const userId = req.params.userId as string;
  const b = req.body as z.infer<typeof patchBody>;
  const m = await findManageable(organizationId, userId);
  if (b.password && (await prisma.membership.count({ where: { userId } })) > 1) {
    throw conflict("Esta pessoa participa de outra empresa; só ela pode trocar a própria senha.");
  }
  const passwordHash = b.password ? await hashPassword(b.password) : null;
  await prisma.$transaction(async (tx) => {
    if (b.role) await tx.membership.update({ where: { id: m.id }, data: { role: b.role } });
    if (passwordHash) {
      await tx.user.update({ where: { id: userId }, data: { passwordHash, failedLoginCount: 0, lockedUntil: null } });
      await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    }
  });
  if (b.password) officeEvents.emit("disconnect-user", userId);
  await audit({ action: b.password ? "member.password_reset" : "member.role_changed", organizationId, userId: by, entity: "User", entityId: userId, metadata: b.role ? { role: b.role } : {}, req });
  res.status(204).end();
});

membersRouter.delete("/:userId", requireRole("OWNER"), validate(params, "params"), async (req, res) => {
  const { organizationId, userId: by } = authOf(req);
  const userId = req.params.userId as string;
  const m = await findManageable(organizationId, userId);
  await prisma.$transaction([
    prisma.membership.delete({ where: { id: m.id } }),
    prisma.session.updateMany({ where: { userId, organizationId, revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);
  officeEvents.emit("disconnect-user", userId);
  await audit({ action: "member.removed", organizationId, userId: by, entity: "User", entityId: userId, req });
  res.status(204).end();
});
