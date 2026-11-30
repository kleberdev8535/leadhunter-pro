import { describe, expect, it } from "vitest";
import { CORE, ELEVATOR_Z, FLOORS, HALF_D, HALF_W, LANE_Z, POINTS_OF_INTEREST, ROOMS, STATIONS, pickStation, route, seatExit } from "./building/layout";
import { behaviorFor, type AgentStatus } from "./agents/behavior";

// As estações que o backend atribui a cada agente (AGENT_REGISTRY).
const BACKEND_STATIONS = ["prospect-1", "analysis-1", "crm-1", "comms-1", "manager-1"];
const STATUSES: AgentStatus[] = ["IDLE", "AVAILABLE", "ASSIGNED", "WORKING", "WAITING", "PAUSED", "COMPLETED", "ERROR", "OFFLINE"];

describe("planta do prédio", () => {
  it("tem as 7 salas e o terraço", () => {
    expect(ROOMS.map((r) => r.name).sort()).toEqual(["Análise", "CRM", "Comunicação", "Descanso", "Gerenciamento", "Prospecção", "Recepção", "Terraço"]);
  });
  it("todas as estações do backend existem e ficam dentro da sala certa", () => {
    for (const id of BACKEND_STATIONS) expect(STATIONS.some((s) => s.id === id)).toBe(true);
    for (const s of STATIONS) {
      const room = ROOMS.find((r) => r.id === s.room)!;
      expect(s.floor).toBe(room.floor);
      expect(Math.sign(s.x)).toBe(room.side);
      expect(Math.abs(s.x)).toBeGreaterThan(CORE);
      expect(Math.abs(s.x)).toBeLessThan(HALF_W);
    }
  });
  it("pontos de passeio ficam dentro do prédio", () => {
    for (const p of POINTS_OF_INTEREST) {
      expect(p.floor).toBeGreaterThanOrEqual(0);
      expect(p.floor).toBeLessThan(FLOORS);
      expect(Math.abs(p.x)).toBeLessThan(HALF_W);
      expect(Math.abs(p.z)).toBeLessThan(HALF_D);
    }
  });
});

describe("rotas", () => {
  it("toda mesa alcança todo ponto de passeio, e só troca de andar dentro do elevador", () => {
    for (const s of STATIONS) {
      for (const p of POINTS_OF_INTEREST) {
        const steps = [seatExit(s), ...route(seatExit(s), p)];
        expect(steps.at(-1)).toMatchObject({ floor: p.floor, x: p.x, z: p.z });
        for (let i = 1; i < steps.length; i++) {
          const [a, b] = [steps[i - 1]!, steps[i]!];
          if (a.floor !== b.floor) expect([a.x, a.z, b.x, b.z]).toEqual([0, ELEVATOR_Z, 0, ELEVATOR_Z]);
          // Entre salas, só pela faixa de circulação (as divisórias são de vidro).
          else if (a.x !== b.x) expect(a.z).toBe(LANE_Z);
        }
      }
    }
  });
  it("entra e sai da cadeira por trás, sem atravessar a mesa", () => {
    for (const s of STATIONS) expect(seatExit(s).z).toBeLessThan(s.z);
  });
});

describe("ocupação de estações", () => {
  it("duas pessoas não usam a mesma mesa", () => {
    const other = pickStation("prospect-1", new Set(["prospect-1"]));
    expect(other?.id).not.toBe("prospect-1");
    expect(other?.room).toBe("prospect");
    expect(pickStation("prospect-1", new Set())?.id).toBe("prospect-1");
  });
});

describe("visual segue o backend", () => {
  it("só o status WORKING faz o agente digitar e mostrar progresso", () => {
    for (const s of STATUSES) {
      const b = behaviorFor(s);
      expect(b.pose === "type").toBe(s === "WORKING");
      expect(b.showProgress).toBe(s === "WORKING");
    }
  });
  it("só agentes livres passeiam; quem tem tarefa nunca sai da mesa", () => {
    expect(behaviorFor("AVAILABLE").wander).toBe(true);
    expect(behaviorFor("IDLE").wander).toBe(true);
    for (const s of ["WORKING", "ASSIGNED", "WAITING", "PAUSED", "ERROR", "OFFLINE"] as AgentStatus[]) expect(behaviorFor(s).wander).toBe(false);
  });
  it("erro e offline têm visual próprio", () => {
    expect(behaviorFor("ERROR").badge).toBe("error");
    expect(behaviorFor("OFFLINE").place).toBe("none");
  });
});
