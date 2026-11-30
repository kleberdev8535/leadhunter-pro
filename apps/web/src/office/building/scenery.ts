import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CORE, ELEVATOR_Z, FLOORS, FLOOR_H, HALF_D, HALF_W, ROOMS, STATIONS, type Station } from "./layout";

const RED = 0xff1f35;
const cache = new Map<string, THREE.MeshStandardMaterial>();
const std = (color: number, roughness = 0.8, metalness = 0, extra?: THREE.MeshStandardMaterialParameters) => {
  if (extra) return new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  const key = `${color}/${roughness}/${metalness}`;
  let m = cache.get(key);
  if (!m) cache.set(key, (m = new THREE.MeshStandardMaterial({ color, roughness, metalness })));
  return m;
};

/** Junta as peças fixas do mesmo material numa malha só: centenas de desenhos viram poucas dezenas. */
function mergeStatic(root: THREE.Group, keep: Set<THREE.Object3D>) {
  root.updateMatrixWorld(true);
  const groups = new Map<THREE.Material, { cast: boolean; list: THREE.Mesh[] }>();
  const visit = (o: THREE.Object3D) => {
    if (keep.has(o)) return;
    if (o instanceof THREE.Mesh && !Array.isArray(o.material)) {
      const g = groups.get(o.material as THREE.Material) ?? { cast: false, list: [] };
      g.cast ||= o.castShadow;
      g.list.push(o);
      groups.set(o.material as THREE.Material, g);
    }
    o.children.forEach(visit);
  };
  visit(root);
  for (const [mat, { cast, list }] of groups) {
    if (list.length < 2) continue;
    const geos = list.map((m) => {
      const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(m.matrixWorld);
      for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(k)) g.deleteAttribute(k);
      return g;
    });
    const merged = mergeGeometries(geos);
    if (!merged) continue;
    merged.clearGroups();
    geos.forEach((g) => g.dispose());
    list.forEach((m) => { m.removeFromParent(); m.geometry.dispose(); });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    root.add(mesh);
  }
}
const glow = (color: number, intensity = 2) => new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: intensity });

function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  draw(cv.getContext("2d")!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const woodTexture = (base: [number, number, number]) => {
  const t = canvasTexture(512, 512, (c) => {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 2; x++) {
        const k = 0.86 + Math.random() * 0.2;
        c.fillStyle = `rgb(${base.map((v) => Math.round(v * k)).join(",")})`;
        c.fillRect(x * 256 - (y % 2) * 128, y * 64, 256, 64);
        c.fillRect(x * 256 - (y % 2) * 128 + 512, y * 64, 256, 64);
      }
      c.fillStyle = "rgba(0,0,0,.35)";
      c.fillRect(0, y * 64, 512, 2);
    }
    for (let i = 0; i < 900; i++) {
      c.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`;
      c.fillRect(Math.random() * 512, Math.random() * 512, 30 + Math.random() * 90, 1);
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 2);
  return t;
};

export interface Scenery {
  root: THREE.Group;
  cabin: THREE.Group;
  doors: { floor: number; left: THREE.Mesh; right: THREE.Mesh }[];
  setMonitor(stationId: string, on: boolean): void;
}

export function buildScenery(): Scenery {
  // Materiais novos a cada montagem: a cena anterior descarta os dela.
  cache.clear();
  sky = null;
  const root = new THREE.Group();
  const M = {
    concrete: std(0x151517, 0.7),
    slab: std(0x0c0c0e, 0.55, 0.2),
    wall: std(0xd9d7d3, 0.9),
    wallDark: std(0x2a2a2d, 0.85),
    accent: std(0xa90d1f, 0.75),
    glass: new THREE.MeshPhysicalMaterial({ color: 0xbfd4e0, roughness: 0.04, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide }),
    door: new THREE.MeshPhysicalMaterial({ color: 0x9fb3c0, roughness: 0.05, transparent: true, opacity: 0.22, depthWrite: false }),
    metal: std(0x8d9299, 0.35, 0.85),
    black: std(0x111113, 0.45, 0.15),
    fabric: std(0x24262b, 0.95),
    red: std(0xc21226, 0.7),
    oak: std(0xffffff, 0.55, 0, { map: woodTexture([176, 128, 84]) }),
    floorWood: std(0xffffff, 0.5, 0, { map: woodTexture([150, 112, 78]) }),
    tile: std(0xb9b9bb, 0.25, 0.05),
    carpet: std(0x3b3e45, 1),
    marble: std(0xe9e7e4, 0.2),
    leaf: std(0x2f6b35, 0.8),
    leaf2: std(0x3f8546, 0.8),
    soil: std(0x2b1d14, 1),
    light: glow(0xfff1dc, 2.4),
    neon: new THREE.MeshBasicMaterial({ color: 0xff0f28, toneMapped: false }),
  };

  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = root, r = 0) => {
    const mesh = new THREE.Mesh(r ? new RoundedBoxGeometry(w, h, d, 3, r) : new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    mesh.castShadow = m !== M.glass && m !== M.door && m !== M.light && m !== M.neon;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const cyl = (r1: number, r2: number, h: number, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = root, seg = 20) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, seg), m);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const group = (x: number, y: number, z: number, yaw = 0) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = yaw;
    root.add(g);
    return g;
  };

  // ── Rua e entorno ──
  const ground = new THREE.Mesh(new THREE.CircleGeometry(60, 48), std(0x070708, 0.85));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.36;
  ground.receiveShadow = true;
  root.add(ground);
  box(HALF_W * 2 + 7, 0.16, HALF_D * 2 + 6, std(0x2b2b2e, 0.9), 0, -0.27, 0.8);
  const tree = (x: number, z: number, s = 1) => {
    const g = group(x, -0.2, z);
    g.scale.setScalar(s);
    cyl(0.09, 0.14, 1.6, std(0x4a3324, 1), 0, 0.8, 0, g, 8);
    for (let i = 0; i < 9; i++) {
      const a = i * 2.4;
      const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(0.45 + (i % 3) * 0.1, 2), i % 2 ? M.leaf : M.leaf2);
      leaf.position.set(Math.cos(a) * 0.45, 1.75 + (i % 4) * 0.28, Math.sin(a) * 0.45);
      leaf.castShadow = true;
      g.add(leaf);
    }
  };
  tree(-12.4, 1.4, 0.9);
  tree(-11.9, -2, 0.7);
  tree(12.4, 1.2, 0.85);
  tree(11.9, -2, 0.95);

  // ── Estrutura ──
  for (let f = 0; f <= FLOORS; f++) {
    const y = f * FLOOR_H;
    if (f === FLOORS) {
      // A cobertura só cobre a gerência e o núcleo; o outro lado é terraço.
      box(HALF_W + CORE + 0.3, 0.22, HALF_D * 2 + 0.4, M.slab, -(HALF_W - CORE) / 2 - 0.15, y - 0.11, 0);
      box(HALF_W + CORE + 0.3, 0.05, 0.04, M.neon, -(HALF_W - CORE) / 2 - 0.15, y - 0.11, HALF_D + 0.22);
    } else {
      box(HALF_W * 2 + 0.5, 0.24, HALF_D * 2 + 0.4, M.slab, 0, y - 0.12, 0);
      box(HALF_W * 2 + 0.5, 0.045, 0.04, M.neon, 0, y - 0.1, HALF_D + 0.22);
    }
  }
  const floorMat: Record<string, THREE.Material> = {
    reception: M.marble, lounge: M.floorWood, crm: M.carpet, comms: M.carpet, prospect: M.floorWood, analysis: M.floorWood, manager: M.floorWood, terrace: std(0x6b5440, 0.8),
  };
  const roomW = HALF_W - CORE;
  for (const r of ROOMS) {
    const y = r.floor * FLOOR_H;
    const cx = r.side * (CORE + roomW / 2);
    box(roomW, 0.03, HALF_D * 2, floorMat[r.id]!, cx, y + 0.015, 0);
    if (r.id === "terrace") continue;
    box(roomW, FLOOR_H - 0.24, 0.14, r.id === "manager" ? M.wallDark : M.wall, cx, y + (FLOOR_H - 0.24) / 2, -HALF_D);
    // Faixa de destaque e rodapé.
    box(roomW, 0.5, 0.02, r.floor % 2 ? M.accent : M.wallDark, cx, y + 0.3, -HALF_D + 0.08);
    // Janelas de fundo: céu noturno com prédios ao longe.
    for (const k of [-0.28, 0.28]) {
      const wx = cx + roomW * k;
      box(2.1, 1.25, 0.06, M.black, wx, y + 1.75, -HALF_D + 0.07);
      const sky = new THREE.Mesh(new THREE.PlaneGeometry(1.96, 1.12), new THREE.MeshBasicMaterial({ map: skyline() }));
      sky.position.set(wx, y + 1.75, -HALF_D + 0.11);
      root.add(sky);
      box(0.04, 1.12, 0.03, M.black, wx, y + 1.75, -HALF_D + 0.12);
    }
    // Fachada lateral de vidro com montantes.
    box(0.04, FLOOR_H - 0.24, HALF_D * 2, M.glass, r.side * HALF_W, y + (FLOOR_H - 0.24) / 2, 0);
    for (const z of [-HALF_D, -1, 1, HALF_D]) box(0.1, FLOOR_H - 0.24, 0.1, M.black, r.side * HALF_W, y + (FLOOR_H - 0.24) / 2, z);
    // Divisória de vidro com o núcleo; a passagem fica na faixa de circulação.
    box(0.05, FLOOR_H - 0.24, 3.6, M.glass, r.side * CORE, y + (FLOOR_H - 0.24) / 2, 1.2);
    box(0.08, FLOOR_H - 0.24, 0.08, M.black, r.side * CORE, y + (FLOOR_H - 0.24) / 2, -0.6);
    box(0.08, FLOOR_H - 0.24, 0.08, M.black, r.side * CORE, y + (FLOOR_H - 0.24) / 2, HALF_D);
    // Luminárias.
    for (const k of [-0.26, 0.26]) box(2.2, 0.05, 0.3, M.light, cx + roomW * k, y + FLOOR_H - 0.28, 0.1);
    const lamp = new THREE.PointLight(0xfff0dd, 17, 10.5, 1.65);
    lamp.position.set(cx, y + 2.45, 1);
    root.add(lamp);
  }
  // Guarda-corpo do terraço.
  const ty = 3 * FLOOR_H;
  box(roomW, 0.95, 0.04, M.glass, CORE + roomW / 2, ty + 0.48, HALF_D);
  box(roomW, 0.05, 0.07, M.metal, CORE + roomW / 2, ty + 0.97, HALF_D);
  box(roomW, 0.95, 0.04, M.glass, CORE + roomW / 2, ty + 0.48, -HALF_D);
  box(0.04, 0.95, HALF_D * 2, M.glass, HALF_W, ty + 0.48, 0);
  box(0.07, 0.05, HALF_D * 2, M.metal, HALF_W, ty + 0.97, 0);
  const tl = new THREE.PointLight(0xffd9b0, 9, 9, 1.7);
  tl.position.set(5.5, ty + 2.2, 1);
  root.add(tl);

  // ── Núcleo e elevador panorâmico ──
  const doors: Scenery["doors"] = [];
  for (let f = 0; f < FLOORS; f++) {
    const y = f * FLOOR_H;
    box(CORE * 2, 0.03, HALF_D * 2, M.tile, 0, y + 0.015, 0);
    for (const s of [-1, 1]) box(CORE - 0.62, FLOOR_H - 0.24, 0.12, M.wallDark, s * (CORE + 0.62) / 2, y + (FLOOR_H - 0.24) / 2, ELEVATOR_Z + 0.45);
    box(1.24, FLOOR_H - 0.24 - 2.15, 0.12, M.wallDark, 0, y + 2.15 + (FLOOR_H - 0.24 - 2.15) / 2, ELEVATOR_Z + 0.45);
    box(1.34, 0.04, 0.14, M.neon, 0, y + 2.17, ELEVATOR_Z + 0.46);
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.36), new THREE.MeshBasicMaterial({ map: canvasTexture(128, 96, (c) => { c.fillStyle = "#000"; c.fillRect(0, 0, 128, 96); c.fillStyle = "#ff2b3f"; c.font = "bold 72px Inter, sans-serif"; c.textAlign = "center"; c.fillText(f === 0 ? "T" : String(f), 64, 74); }) }));
    plate.position.set(0, y + 2.48, ELEVATOR_Z + 0.52);
    root.add(plate);
    const left = box(0.62, 2.14, 0.03, M.door, -0.31, y + 1.08, ELEVATOR_Z + 0.5);
    const right = box(0.62, 2.14, 0.03, M.door, 0.31, y + 1.08, ELEVATOR_Z + 0.5);
    doors.push({ floor: f, left, right });
    plant(-1.15, y, 2.2, 0.9);
  }
  box(CORE * 2, FLOORS * FLOOR_H, 0.1, M.concrete, 0, (FLOORS * FLOOR_H) / 2, -HALF_D - 0.02);
  const cabin = group(0, 0, ELEVATOR_Z);
  box(1.3, 0.06, 0.9, M.metal, 0, 0.03, 0, cabin);
  box(1.3, 0.06, 0.9, M.light, 0, 2.3, 0, cabin);
  box(1.3, 2.3, 0.04, M.metal, 0, 1.15, -0.42, cabin);

  function plant(x: number, y: number, z: number, s = 1) {
    const g = group(x, y, z);
    g.scale.setScalar(s);
    cyl(0.2, 0.15, 0.4, M.black, 0, 0.2, 0, g);
    cyl(0.18, 0.18, 0.02, M.soil, 0, 0.4, 0, g);
    for (let i = 0; i < 14; i++) {
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6), i % 2 ? M.leaf : M.leaf2);
      leaf.scale.set(0.16, 1, 0.42);
      const a = i * 2.39;
      leaf.position.set(Math.cos(a) * 0.17, 0.66 + (i % 5) * 0.09, Math.sin(a) * 0.17);
      leaf.rotation.set(Math.sin(a) * 0.55, -a, -Math.cos(a) * 0.55);
      leaf.castShadow = true;
      g.add(leaf);
    }
  }

  // ── Estações de trabalho ──
  const screens = new Map<string, { on: THREE.Material; mesh: THREE.Mesh; light: THREE.Mesh }>();
  const offMat = std(0x050506, 0.25, 0.1);
  const screenTex = canvasTexture(512, 300, (c) => {
    c.fillStyle = "#08090c";
    c.fillRect(0, 0, 512, 300);
    c.fillStyle = "#ff2b3f";
    c.fillRect(0, 0, 512, 26);
    for (let i = 0; i < 9; i++) {
      c.fillStyle = i % 3 ? "#49505e" : "#e8e8ea";
      c.fillRect(24, 50 + i * 26, 120 + ((i * 67) % 150), 10);
    }
    for (let i = 0; i < 6; i++) {
      c.fillStyle = "#ff4d5a";
      c.fillRect(330 + i * 27, 250 - 40 - ((i * 53) % 110), 18, 40 + ((i * 53) % 110));
    }
  });
  const chair = (g: THREE.Object3D, big = false) => {
    const m = big ? M.black : M.fabric;
    box(0.5, 0.09, 0.48, m, 0, 0.45, 0, g, 0.04);
    const back = box(0.48, big ? 0.78 : 0.6, 0.08, m, 0, big ? 0.92 : 0.83, -0.28, g, 0.035);
    back.rotation.x = -0.1;
    cyl(0.03, 0.03, 0.3, M.metal, 0, 0.27, 0, g, 10);
    for (let i = 0; i < 5; i++) {
      const leg = box(0.05, 0.04, 0.3, M.black, Math.sin(i * 1.2566) * 0.14, 0.08, Math.cos(i * 1.2566) * 0.14, g);
      leg.rotation.y = i * 1.2566;
    }
    for (const s of [-1, 1]) box(0.05, 0.03, 0.28, M.black, s * 0.29, 0.66, -0.02, g, 0.012);
  };
  const desk = (s: Station) => {
    const big = s.id === "manager-1";
    const g = group(s.x, s.floor * FLOOR_H + 0.03, s.z, s.yaw);
    chair(g, big);
    const w = big ? 2 : 1.5;
    box(w, 0.045, 0.75, M.oak, 0, 0.73, 0.72, g, 0.012);
    for (const k of [-1, 1]) box(0.05, 0.71, 0.66, M.black, k * (w / 2 - 0.05), 0.36, 0.72, g);
    box(w - 0.1, 0.012, 0.012, M.neon, 0, 0.7, 1.09, g);
    // Monitor na lateral da mesa para não esconder o rosto.
    const mon = new THREE.Group();
    mon.position.set(s.yaw > 0 ? 0.36 : -0.36, 0.755, 0.86);
    mon.rotation.y = s.yaw > 0 ? 0.42 : -0.42;
    g.add(mon);
    box(0.62, 0.37, 0.03, M.black, 0, 0.33, 0, mon, 0.012);
    box(0.05, 0.16, 0.04, M.metal, 0, 0.09, 0.02, mon);
    box(0.22, 0.012, 0.16, M.metal, 0, 0.008, 0, mon);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.58, 0.33), offMat);
    screen.position.set(0, 0.33, -0.018);
    screen.rotation.y = Math.PI;
    mon.add(screen);
    const light = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.02), M.neon);
    light.position.set(0, 0.2, 0.018);
    light.visible = false;
    mon.add(light);
    box(0.44, 0.015, 0.15, M.black, 0, 0.765, 0.52, g, 0.006);
    box(0.06, 0.02, 0.1, M.black, 0.33, 0.765, 0.5, g, 0.008);
    cyl(0.035, 0.03, 0.09, M.red, s.yaw > 0 ? -0.5 : 0.5, 0.8, 0.8, g, 14);
    box(0.22, 0.03, 0.3, M.marble, s.yaw > 0 ? -0.5 : 0.5, 0.77, 0.6, g);
    screens.set(s.id, { on: new THREE.MeshBasicMaterial({ map: screenTex }), mesh: screen, light });
  };
  STATIONS.forEach(desk);

  // ── Mobiliário por sala ──
  const shelf = (x: number, floor: number) => {
    const g = group(x, floor * FLOOR_H + 0.03, -HALF_D + 0.3);
    box(1.3, 1.9, 0.04, M.oak, 0, 0.95, -0.14, g);
    for (const k of [-1, 1]) box(0.04, 1.9, 0.32, M.oak, k * 0.65, 0.95, 0, g);
    const colors = [0x7a1420, 0x1c1c20, 0xbdb9b2, 0x40444d, 0xc21226];
    for (let r = 0; r < 5; r++) {
      box(1.3, 0.03, 0.32, M.oak, 0, 0.02 + r * 0.46, 0, g);
      if (r === 4) continue;
      let bx = -0.58;
      for (let i = 0; bx < 0.5; i++) {
        const bw = 0.04 + ((i * 7 + r * 3) % 4) * 0.012;
        const bh = 0.26 + ((i * 5 + r) % 4) * 0.03;
        box(bw, bh, 0.2, std(colors[(i + r * 2) % 5]!, 0.85), bx, 0.04 + r * 0.46 + bh / 2, 0, g);
        bx += bw + 0.006;
      }
    }
  };
  const sofa = (x: number, y: number, z: number, yaw: number) => {
    const g = group(x, y + 0.03, z, yaw);
    box(2, 0.28, 0.85, M.red, 0, 0.3, 0, g, 0.08);
    box(2, 0.5, 0.22, M.red, 0, 0.6, -0.36, g, 0.08);
    for (const k of [-1, 1]) {
      box(0.2, 0.42, 0.85, M.red, k * 0.98, 0.42, 0, g, 0.07);
      box(0.82, 0.14, 0.6, std(0xd21a30, 0.8), k * 0.43, 0.48, 0.06, g, 0.05);
    }
  };
  const picture = (x: number, floor: number, draw: (c: CanvasRenderingContext2D) => void, w = 1.5, h = 0.95) => {
    box(w + 0.08, h + 0.08, 0.05, M.black, x, floor * FLOOR_H + 1.75, -HALF_D + 0.1);
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: canvasTexture(384, 240, draw) }));
    p.position.set(x, floor * FLOOR_H + 1.75, -HALF_D + 0.135);
    root.add(p);
  };
  // Recepção
  box(3, 1.05, 0.6, M.black, -6.2, 0.55, 0.9, root, 0.04);
  box(3.1, 0.05, 0.75, M.marble, -6.2, 1.1, 0.9);
  box(2.9, 0.05, 0.02, M.neon, -6.2, 0.25, 1.21);
  sofa(-3.4, 0, -2.35, 0);
  plant(-9.4, 0.03, 2.3, 1.2);
  plant(-2.1, 0.03, 2.3);
  picture(-5.8, 0, (c) => { c.fillStyle = "#050505"; c.fillRect(0, 0, 384, 240); c.fillStyle = "#ff2b3f"; c.font = "bold 46px Inter, sans-serif"; c.textAlign = "center"; c.fillText("LeadHunter", 192, 118); c.fillStyle = "#fff"; c.font = "24px Inter, sans-serif"; c.fillText("P R O", 192, 160); });
  // Descanso
  sofa(5, 0, 1.3, 0.35);
  sofa(8.5, 0, 1, -0.9);
  box(1.1, 0.06, 0.6, M.oak, 6.7, 0.42, 2.1, root, 0.02);
  for (const [a, b] of [[-0.45, -0.22], [0.45, -0.22], [-0.45, 0.22], [0.45, 0.22]]) cyl(0.025, 0.025, 0.38, M.black, 6.7 + a!, 0.22, 2.1 + b!, root, 8);
  box(2.4, 0.9, 0.55, M.oak, 8.3, 0.48, -2.65);
  box(2.45, 0.05, 0.6, M.marble, 8.3, 0.95, -2.65);
  box(0.4, 0.45, 0.35, M.metal, 7.7, 1.2, -2.65, root, 0.03);
  box(0.12, 0.03, 0.02, M.neon, 7.7, 1.33, -2.46);
  for (let i = 0; i < 4; i++) cyl(0.035, 0.03, 0.08, i % 2 ? M.marble : M.red, 8.3 + i * 0.16, 1.02, -2.55, root, 12);
  plant(9.4, 0.03, 2.4, 1.25);
  plant(2.3, 0.03, -2.5);
  // Andares de trabalho
  shelf(-9.1, 2);
  shelf(9.1, 2);
  shelf(-9.1, 1);
  shelf(-9, 3);
  shelf(9.1, 1);
  picture(-5.8, 1, (c) => { c.fillStyle = "#fafafa"; c.fillRect(0, 0, 384, 240); ["#c21226", "#222", "#777", "#e8505b"].forEach((k, i) => { c.fillStyle = k; c.fillRect(18 + i * 92, 14, 78, 18); for (let j = 0; j < 4 - (i % 3); j++) { c.fillStyle = "#e2e2e2"; c.fillRect(18 + i * 92, 44 + j * 46, 78, 36); } }); });
  picture(5.8, 2, (c) => { c.fillStyle = "#0a0a0c"; c.fillRect(0, 0, 384, 240); c.strokeStyle = "#ff2b3f"; c.lineWidth = 6; c.beginPath(); [200, 160, 175, 110, 125, 60].forEach((y, i) => (i ? c.lineTo(24 + i * 66, y) : c.moveTo(24, y))); c.stroke(); for (let i = 0; i < 8; i++) { c.fillStyle = "#3a3d45"; c.fillRect(26 + i * 44, 220 - i * 12, 22, i * 12 + 6); } });
  picture(5.8, 1, (c) => { c.fillStyle = "#f4f4f4"; c.fillRect(0, 0, 384, 240); for (let i = 0; i < 4; i++) { c.fillStyle = i % 2 ? "#c21226" : "#333"; c.beginPath(); c.roundRect(i % 2 ? 170 : 24, 20 + i * 52, 190, 38, 14); c.fill(); } });
  for (const f of [1, 2]) {
    plant(-2.2, f * FLOOR_H + 0.03, 2.4);
    plant(9.4, f * FLOOR_H + 0.03, 2.4, 1.1);
    plant(-9.4, f * FLOOR_H + 0.03, 2.4, 1.1);
  }
  // Gerência
  const rug = box(4.6, 0.015, 3.2, std(0x5d0a14, 1), -5.6, 3 * FLOOR_H + 0.04, 0.6);
  rug.castShadow = false;
  sofa(-2.9, 3 * FLOOR_H, 1.3, -1.2);
  plant(-9.4, 3 * FLOOR_H + 0.03, 2.4, 1.2);
  // Terraço
  for (const [x, z] of [[5.6, 1.6], [7.2, -0.8]] as const) {
    cyl(0.45, 0.45, 0.04, M.oak, x, ty + 0.75, z);
    cyl(0.04, 0.04, 0.74, M.black, x, ty + 0.38, z);
    for (const a of [0.6, 3.6]) {
      const g = group(x + Math.sin(a) * 0.85, ty + 0.03, z + Math.cos(a) * 0.85, a + Math.PI);
      box(0.45, 0.06, 0.45, M.red, 0, 0.45, 0, g, 0.03);
      box(0.45, 0.5, 0.05, M.red, 0, 0.75, -0.22, g, 0.02);
      for (const [p, q] of [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) cyl(0.018, 0.018, 0.44, M.black, p!, 0.22, q!, g, 6);
    }
  }
  for (const x of [2.4, 4.4, 9.3]) plant(x, ty + 0.03, -2.4, 1.3);

  // Letreiro na cobertura
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(8.4, 1.5),
    new THREE.MeshBasicMaterial({ transparent: true, map: canvasTexture(1344, 240, (c) => { c.font = "800 160px Inter, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.shadowColor = "#ff1f35"; c.shadowBlur = 40; c.fillStyle = "#ff2b3f"; c.fillText("LEADHUNTER", 672, 124); c.shadowBlur = 0; c.fillStyle = "#ffd9dc"; c.font = "800 160px Inter, sans-serif"; c.globalAlpha = 0.35; c.fillText("LEADHUNTER", 672, 124); }) }),
  );
  (sign.material as THREE.MeshBasicMaterial).toneMapped = false;
  sign.position.set(-4.6, FLOORS * FLOOR_H + 0.95, 1.2);
  root.add(sign);
  for (const x of [-8, -4.6, -1.2]) box(0.06, 0.9, 0.06, M.black, x, FLOORS * FLOOR_H + 0.4, 1.1);
  const signLight = new THREE.PointLight(RED, 10, 8, 1.6);
  signLight.position.set(-4.6, FLOORS * FLOOR_H + 1, 2);
  root.add(signLight);

  const keep = new Set<THREE.Object3D>([cabin, ...doors.flatMap((d) => [d.left, d.right]), ...[...screens.values()].flatMap((s) => [s.mesh, s.light])]);
  mergeStatic(root, keep);

  return {
    root,
    cabin,
    doors,
    setMonitor(id, on) {
      const s = screens.get(id);
      if (!s) return;
      s.mesh.material = on ? s.on : offMat;
      s.light.visible = on;
    },
  };
}

let sky: THREE.Texture | null = null;
function skyline() {
  sky ??= canvasTexture(512, 300, (c) => {
    const g = c.createLinearGradient(0, 0, 0, 300);
    g.addColorStop(0, "#0c1a33");
    g.addColorStop(1, "#3a5278");
    c.fillStyle = g;
    c.fillRect(0, 0, 512, 300);
    for (let i = 0; i < 14; i++) {
      const h = 70 + ((i * 71) % 150);
      c.fillStyle = `rgb(${16 + (i % 3) * 6},${20 + (i % 3) * 6},${32 + (i % 3) * 8})`;
      c.fillRect(i * 38 - 6, 300 - h, 34, h);
      for (let y = 300 - h + 8; y < 292; y += 14) for (let x = 0; x < 3; x++) if ((i * 7 + y + x * 5) % 3) { c.fillStyle = "rgba(255,214,140,.75)"; c.fillRect(i * 38 + x * 10, y, 5, 7); }
    }
  });
  return sky;
}
