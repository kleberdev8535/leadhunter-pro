/**
 * Planta do mini prédio, em metros. x = largura, z = profundidade (a frente, +z, fica aberta para a câmera).
 * Sem dependência do three.js, para que as rotas sejam testáveis.
 */
export const FLOOR_H = 2.8;
export const HALF_W = 10;
export const HALF_D = 3;
/** Meia largura do núcleo central, onde fica o elevador. */
export const CORE = 1.6;
/** Faixa de circulação, atrás das mesas. */
export const LANE_Z = -1.65;
export const ELEVATOR_Z = -2.45;
export const FLOORS = 4;

export interface Spot {
  floor: number;
  x: number;
  z: number;
}

export interface Room {
  id: string;
  name: string;
  floor: number;
  side: -1 | 1;
}

export const ROOMS: readonly Room[] = [
  { id: "reception", name: "Recepção", floor: 0, side: -1 },
  { id: "lounge", name: "Descanso", floor: 0, side: 1 },
  { id: "crm", name: "CRM", floor: 1, side: -1 },
  { id: "comms", name: "Comunicação", floor: 1, side: 1 },
  { id: "prospect", name: "Prospecção", floor: 2, side: -1 },
  { id: "analysis", name: "Análise", floor: 2, side: 1 },
  { id: "manager", name: "Gerenciamento", floor: 3, side: -1 },
  { id: "terrace", name: "Terraço", floor: 3, side: 1 },
];

export interface Station extends Spot {
  id: string;
  room: string;
  /** Direção para onde a pessoa olha sentada (radianos; 0 = de frente para a câmera). */
  yaw: number;
}

const YAW = 0.75;
const st = (id: string, room: string, floor: number, x: number, yaw: number): Station => ({ id, room, floor, x, z: 0.1, yaw });

export const STATIONS: readonly Station[] = [
  st("prospect-1", "prospect", 2, -8.1, YAW),
  st("prospect-2", "prospect", 2, -5.6, YAW),
  st("prospect-3", "prospect", 2, -3.2, YAW),
  st("analysis-1", "analysis", 2, 4.2, -YAW),
  st("analysis-2", "analysis", 2, 7.6, -YAW),
  st("crm-1", "crm", 1, -7.4, YAW),
  st("crm-2", "crm", 1, -4, YAW),
  st("comms-1", "comms", 1, 4.2, -YAW),
  st("comms-2", "comms", 1, 7.6, -YAW),
  st("manager-1", "manager", 3, -5.6, 0.45),
];

/** Lugares para onde quem está livre vai passear. */
export const POINTS_OF_INTEREST: readonly (Spot & { yaw: number; label: string })[] = [
  { floor: 0, x: 8.3, z: -1.9, yaw: Math.PI, label: "café" },
  { floor: 0, x: 3.2, z: 1.4, yaw: 0.6, label: "sofá" },
  { floor: 0, x: -3, z: 1.2, yaw: -0.8, label: "recepção" },
  { floor: 0, x: -9, z: 0.8, yaw: -Math.PI / 2, label: "janela" },
  { floor: 1, x: 9.2, z: -1, yaw: Math.PI / 2, label: "janela" },
  { floor: 1, x: -2.3, z: 0.8, yaw: 0.2, label: "quadro" },
  { floor: 2, x: 2.4, z: 0.6, yaw: 0.4, label: "corredor" },
  { floor: 3, x: 4.5, z: 1.2, yaw: 0.3, label: "terraço" },
  { floor: 3, x: 8, z: 0.8, yaw: 1, label: "terraço" },
];

export const stationById = (id: string) => STATIONS.find((s) => s.id === id);

/** Ponto atrás da cadeira: por onde a pessoa entra e sai sem atravessar a mesa. */
export const seatExit = (s: Station): Spot => ({ floor: s.floor, x: s.x - Math.sin(s.yaw) * 0.75, z: s.z - Math.cos(s.yaw) * 0.75 });

/**
 * Rota em linhas retas pela faixa de circulação. Trocar de andar sempre passa pelo elevador.
 * `lane` é um pequeno desvio por pessoa, para não andarem uma dentro da outra.
 */
export function route(from: Spot, to: Spot, lane = 0): Spot[] {
  const z = LANE_Z + lane;
  const steps: Spot[] = [];
  if (from.floor === to.floor) {
    steps.push({ floor: from.floor, x: from.x, z }, { floor: to.floor, x: to.x, z });
  } else {
    steps.push(
      { floor: from.floor, x: from.x, z },
      { floor: from.floor, x: 0, z },
      { floor: from.floor, x: 0, z: ELEVATOR_Z },
      { floor: to.floor, x: 0, z: ELEVATOR_Z },
      { floor: to.floor, x: 0, z },
      { floor: to.floor, x: to.x, z },
    );
  }
  steps.push({ floor: to.floor, x: to.x, z: to.z });
  return steps;
}

/** Cada pessoa tem a sua estação; se já estiver ocupada, usa outra livre da mesma sala (ou qualquer uma). */
export function pickStation(preferred: string, taken: ReadonlySet<string>): Station | null {
  const wanted = stationById(preferred);
  if (wanted && !taken.has(wanted.id)) return wanted;
  const free = STATIONS.filter((s) => !taken.has(s.id));
  return free.find((s) => s.room === wanted?.room) ?? free[0] ?? null;
}
