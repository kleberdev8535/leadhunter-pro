import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { api, registerAndLogin, resetDb } from "./helpers.js";
import { prisma } from "../src/lib/prisma.js";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const friend = { name: "Amigo", email: "amigo@teste.com", password: "SenhaAmigo1" };
const login = (password = friend.password) => api().post("/api/auth/login").send({ email: friend.email, password });

describe("Equipe", () => {
  it("membro vê os mesmos leads, não mexe em chaves nem na equipe, e perde o acesso na hora", async () => {
    const o = await registerAndLogin();
    await api().post("/api/crm/leads").set(auth(o.token)).send({ companyName: "Cantina", city: "Osasco" }).expect(201);
    const { body } = await api().post("/api/members").set(auth(o.token)).send(friend).expect(201);
    const t = (await login().expect(200)).body.accessToken as string;
    expect((await api().get("/api/crm/leads").set(auth(t)).expect(200)).body).toHaveLength(1);
    await api().delete("/api/integrations/google-places").set(auth(t)).expect(403);
    await api().get("/api/members").set(auth(t)).expect(403);
    await api().post("/api/members").set(auth(t)).send({ ...friend, email: "x@teste.com" }).expect(403);
    await api().patch(`/api/members/${body.id}`).set(auth(o.token)).send({ role: "ADMIN" }).expect(204);
    await api().get("/api/members").set(auth(t)).expect(200);
    await api().delete(`/api/members/${o.userId}`).set(auth(t)).expect(403);
    await api().patch(`/api/members/${body.id}`).set(auth(o.token)).send({ password: "OutraSenha2" }).expect(204);
    await api().get("/api/crm/leads").set(auth(t)).expect(401);
    await login().expect(401);
    const t2 = (await login("OutraSenha2").expect(200)).body.accessToken as string;
    await api().delete(`/api/members/${body.id}`).set(auth(o.token)).expect(204);
    await api().get("/api/crm/leads").set(auth(t2)).expect(401);
    await login("OutraSenha2").expect(403);
    const other = await registerAndLogin();
    await api().post("/api/members").set(auth(other.token)).send(friend).expect(409);
    await api().post("/api/members").set(auth(o.token)).send(friend).expect(201);
    await login().expect(200);
  });

  it("não assume conta de outra empresa nem altera o dono", async () => {
    const a = await registerAndLogin();
    const b = await registerAndLogin();
    await api().post("/api/members").set(auth(a.token)).send({ ...friend, email: b.input.email }).expect(409);
    await api().patch(`/api/members/${b.userId}`).set(auth(a.token)).send({ password: "OutraSenha2" }).expect(404);
    await api().delete(`/api/members/${b.userId}`).set(auth(a.token)).expect(404);
    await api().delete(`/api/members/${a.userId}`).set(auth(a.token)).expect(404);
  });
});
