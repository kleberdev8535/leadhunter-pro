import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { OfficeAgent, OfficeBridge } from "../bridge";
import { behaviorFor } from "../agents/behavior";
import { ELEVATOR_Z, FLOORS, FLOOR_H, HALF_D, HALF_W, POINTS_OF_INTEREST, ROOMS, pickStation, route, seatExit, type Spot, type Station } from "./layout";
import { buildScenery, type Scenery } from "./scenery";

const WALK_SPEED = 1.15;
const RIDE_SPEED = 1.9;
const FLOOR_Y = 0.03;
const OUTING_MIN = 14;
const OUTING_RANDOM = 26;

type ClipName = "idle" | "look" | "sit" | "sitlook" | "walk" | "wave" | "clap";
type Mode = "walking" | "seated" | "standing" | "celebrating" | "outing" | "visiting";

const KINDS = ["hunter", "scout", "atlas", "writer", "metrics"] as const;

/** Um elevador só: quem chega depois espera a vez. */
class Elevator {
  owner: string | null = null;
  y = 0;
  constructor(private readonly s: Scenery) {}
  /** Leva a cabine até o andar; true quando chegou. */
  bring(floor: number, dt: number) {
    const target = floor * FLOOR_H;
    const d = target - this.y;
    this.y += Math.sign(d) * Math.min(Math.abs(d), RIDE_SPEED * dt);
    this.s.cabin.position.y = this.y;
    return Math.abs(d) < 0.01;
  }
  doors(dt: number, openFloor: number | null) {
    for (const d of this.s.doors) {
      const goal = d.floor === openFloor ? 0.92 : 0.31;
      d.right.position.x += (goal - d.right.position.x) * Math.min(1, dt * 6);
      d.left.position.x = -d.right.position.x;
      d.left.scale.x = d.right.scale.x = 1 - ((d.right.position.x - 0.31) / 0.61) * 0.9;
    }
  }
}

class Person {
  readonly root = new THREE.Group();
  readonly hit: THREE.Mesh;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = new Map<ClipName, THREE.AnimationAction>();
  private readonly tag: HTMLDivElement;
  private readonly label: CSS2DObject;
  private readonly hands: { bone: THREE.Object3D; side: number }[] = [];
  private current: ClipName | null = null;
  private mode: Mode = "standing";
  private spot: Spot;
  private path: Spot[] = [];
  private onArrive: (() => void) | null = null;
  private station: Station | null = null;
  private poi: number | null = null;
  private yawGoal = 0;
  private until = 0;
  private progress: number | null;
  private behavior;

  constructor(
    public data: OfficeAgent,
    gltf: GLTF,
    private readonly index: number,
    private readonly world: World,
  ) {
    const model = gltf.scene;
    model.scale.setScalar(0.01);
    model.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false;
      }
      if (/Bip01_[LR]_Hand$/.test(o.name)) this.hands.push({ bone: o, side: o.name.includes("_L_") ? 1 : -1 });
    });
    this.root.add(model);
    this.mixer = new THREE.AnimationMixer(model);
    for (const c of gltf.animations) this.actions.set(c.name as ClipName, this.mixer.clipAction(c));
    this.mixer.addEventListener("finished", () => this.afterGesture());

    this.hit = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 1.2, 4, 8), new THREE.MeshBasicMaterial());
    this.hit.position.y = 0.9;
    this.hit.visible = false;
    this.hit.userData.agentId = data.id;
    this.root.add(this.hit);

    this.tag = document.createElement("div");
    this.tag.style.cssText = "pointer-events:none;text-align:center;font:600 11px Inter,system-ui,sans-serif;color:#fff";
    this.label = new CSS2DObject(this.tag);
    this.label.center.set(0.5, 1);
    this.root.add(this.label);

    this.behavior = behaviorFor(data.status);
    this.progress = data.progress;
    this.station = this.behavior.place === "station" ? world.claim(data) : null;
    this.spot = this.station ?? { floor: 0, x: 0, z: 0 };
    this.settle(world.now);
    this.drawTag();
  }

  update(a: OfficeAgent) {
    const changed = a.status !== this.data.status;
    this.data = a;
    this.progress = a.progress;
    if (changed) {
      this.behavior = behaviorFor(a.status);
      this.retarget();
    }
    this.drawTag();
  }

  setProgress(p: number) {
    this.progress = p;
    this.drawTag();
  }

  /** Só comemora quando o backend avisa que uma tarefa terminou de verdade. */
  celebrate() {
    if (this.path.length) return;
    this.monitor(false);
    if (this.station && this.mode === "seated") this.spot = seatExit(this.station);
    this.mode = "celebrating";
    this.yawGoal = 0;
    this.play("clap", true);
  }

  private afterGesture() {
    if (this.mode === "celebrating") {
      this.mode = "standing";
      this.retarget();
    } else if (this.mode === "visiting") this.play("idle");
  }

  private monitor(on: boolean) {
    if (this.station) this.world.scenery.setMonitor(this.station.id, on);
  }

  private retarget() {
    if (this.mode === "celebrating") return;
    this.releasePoi();
    this.root.visible = this.behavior.place !== "none";
    this.label.visible = this.root.visible;
    if (this.behavior.place !== "station") return;
    this.station ??= this.world.claim(this.data);
    if (this.mode === "seated" || !this.station) return this.settle(this.world.now);
    this.goToSeat();
  }

  private goToSeat() {
    this.mode = "walking";
    const s = this.station!;
    this.walk(seatExit(s), () => this.settle(this.world.now));
  }

  /** Chegou na mesa: senta (ou fica em pé, em caso de erro). */
  private settle(now: number) {
    const s = this.station;
    if (s && this.behavior.pose !== "stand") {
      this.mode = "seated";
      this.spot = { ...s };
      this.yawGoal = s.yaw;
      this.root.rotation.y = s.yaw;
      this.monitor(this.behavior.pose === "type");
      this.play(this.behavior.pose === "type" ? "sit" : Math.random() < 0.5 ? "sitlook" : "sit");
    } else {
      if (s) this.spot = seatExit(s);
      this.monitor(false);
      this.mode = "standing";
      this.yawGoal = 0;
      this.play("idle");
    }
    this.until = now + OUTING_MIN + Math.random() * OUTING_RANDOM;
  }

  private walk(to: Spot, done: () => void) {
    const here = this.currentSpot();
    // No meio do elevador: termina a viagem antes de mudar de ideia.
    const riding = this.world.elevator.owner === this.data.id;
    if (riding) {
      const exit = this.path.find((p) => p.z !== ELEVATOR_Z) ?? { ...here, z: here.z };
      const keep = this.path.slice(0, this.path.indexOf(exit) + 1);
      this.path = keep.length ? [...keep, ...route(keep.at(-1)!, to, this.lane)] : route(here, to, this.lane);
    } else this.path = route(here, to, this.lane);
    this.onArrive = done;
    this.play("walk");
  }

  private get lane() {
    return (this.index - 2) * 0.16;
  }

  private currentSpot(): Spot {
    return { ...this.spot };
  }

  private releasePoi() {
    if (this.poi !== null) this.world.pois.delete(this.poi);
    this.poi = null;
  }

  private startOuting() {
    const free = POINTS_OF_INTEREST.map((p, i) => ({ p, i })).filter(({ i }) => !this.world.pois.has(i));
    const pick = free[Math.floor(Math.random() * free.length)];
    if (!pick) return;
    this.world.pois.add(pick.i);
    this.poi = pick.i;
    if (this.station) this.spot = seatExit(this.station);
    this.mode = "outing";
    this.walk(pick.p, () => {
      this.mode = "visiting";
      this.yawGoal = pick.p.yaw;
      this.until = this.world.now + 5 + Math.random() * 7;
      const r = Math.random();
      if (r < 0.3) this.play("wave", true);
      else this.play(r < 0.65 ? "look" : "idle");
    });
  }

  private play(name: ClipName, once = false) {
    const next = this.actions.get(name);
    if (!next || (this.current === name && !once)) return;
    const prev = this.current ? this.actions.get(this.current) : null;
    next.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
    next.clampWhenFinished = once;
    if (prev && prev !== next) {
      next.crossFadeFrom(prev, 0.3, false);
    } else next.time = Math.random() * next.getClip().duration;
    next.play();
    this.current = name;
  }

  tick(dt: number, now: number) {
    this.step(dt);
    if (this.mode === "seated" && this.behavior.wander && this.behavior.pose !== "type" && now > this.until) this.startOuting();
    if (this.mode === "visiting" && now > this.until) {
      this.releasePoi();
      this.goToSeat();
    }
    let d = this.yawGoal - this.root.rotation.y;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.root.rotation.y += d * Math.min(1, dt * 7);
    const riding = this.world.elevator.owner === this.data.id && this.spot.z === ELEVATOR_Z;
    this.root.position.set(this.spot.x, riding ? this.world.elevator.y + 0.06 : this.spot.floor * FLOOR_H + FLOOR_Y, this.spot.z);
    this.label.position.y = this.mode === "seated" ? 1.5 : 1.98;
    this.mixer.update(dt);
    // Digitação: as mãos só se mexem quando o backend diz que há tarefa em execução.
    if (this.mode === "seated" && this.behavior.pose === "type") {
      for (const h of this.hands) h.bone.rotateZ(Math.sin(now * 13 + h.side * 1.7) * 0.11 + Math.sin(now * 21 * h.side) * 0.05);
    }
  }

  private step(dt: number) {
    const next = this.path[0];
    if (!next) return;
    const e = this.world.elevator;
    const boarding = next.z === ELEVATOR_Z && this.spot.z !== ELEVATOR_Z;
    if (boarding) {
      if (e.owner && e.owner !== this.data.id) return this.play("idle");
      e.owner = this.data.id;
      this.world.call = this.spot.floor;
      if (!e.bring(this.spot.floor, dt)) return this.play("idle");
      this.world.open = this.spot.floor;
    } else if (next.floor !== this.spot.floor) {
      // Dentro da cabine: vira para a porta e sobe ou desce com ela.
      this.world.open = null;
      this.yawGoal = 0;
      this.play("idle");
      if (!e.bring(next.floor, dt)) return;
      this.spot = { ...next };
      this.path.shift();
      this.world.open = next.floor;
      return;
    }
    this.play("walk");
    const dx = next.x - this.spot.x;
    const dz = next.z - this.spot.z;
    const dist = Math.hypot(dx, dz);
    const move = WALK_SPEED * dt;
    if (dist > 0.02) this.yawGoal = Math.atan2(dx, dz);
    if (dist > move) {
      const moved = { ...this.spot, x: this.spot.x + (dx / dist) * move, z: this.spot.z + (dz / dist) * move };
      this.spot = moved;
      return;
    }
    const leaving = this.spot.z === ELEVATOR_Z || (e.owner === this.data.id && next.z !== ELEVATOR_Z);
    this.spot = { ...next };
    this.path.shift();
    if (leaving && next.z !== ELEVATOR_Z && e.owner === this.data.id) {
      e.owner = null;
      this.world.open = null;
    }
    if (this.path.length === 0) {
      const cb = this.onArrive;
      this.onArrive = null;
      cb?.();
    }
  }

  private drawTag() {
    const badge = { none: "", waiting: "⏳", paused: "⏸", error: "⚠", assigned: "📋" }[this.behavior.badge];
    const p = this.behavior.showProgress && this.progress !== null ? Math.max(3, Math.min(100, this.progress)) : null;
    this.tag.replaceChildren();
    const chip = document.createElement("div");
    chip.textContent = `${badge ? `${badge} ` : ""}${this.data.name}`;
    chip.style.cssText = `display:inline-block;padding:2px 7px;border-radius:6px;background:rgba(0,0,0,.82);border:1px solid ${this.behavior.badge === "error" ? "#ff7a45" : "rgba(255,255,255,.18)"}`;
    this.tag.append(chip);
    if (p !== null) {
      const bar = document.createElement("div");
      bar.style.cssText = "margin:3px auto 0;width:54px;height:5px;border-radius:3px;background:#333;overflow:hidden";
      const fill = document.createElement("div");
      fill.style.cssText = `height:100%;width:${p}%;background:#ff2b3f`;
      bar.append(fill);
      this.tag.append(bar);
    }
  }

  debug() {
    return `${this.data.name}:${this.mode}@${this.spot.floor}/${this.spot.x.toFixed(1)},${this.spot.z.toFixed(1)}`;
  }

  destroy() {
    this.releasePoi();
    this.monitor(false);
    if (this.world.elevator.owner === this.data.id) this.world.elevator.owner = null;
    if (this.station) this.world.taken.delete(this.station.id);
    this.tag.remove();
    this.root.removeFromParent();
    this.mixer.stopAllAction();
  }
}

interface World {
  scenery: Scenery;
  elevator: Elevator;
  taken: Set<string>;
  pois: Set<number>;
  now: number;
  open: number | null;
  call: number | null;
  claim(a: OfficeAgent): Station | null;
}

/** Monta o prédio dentro do container. Quem chama destrói no unmount. */
export function createBuilding(parent: HTMLElement, bridge: OfficeBridge) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;touch-action:none";
  parent.append(renderer.domElement);
  const labels = new CSS2DRenderer();
  labels.domElement.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden";
  parent.append(labels.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  scene.fog = new THREE.Fog(0x000000, 42, 75);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.38;
  const sun = new THREE.DirectionalLight(0xfff4e6, 1.5);
  sun.position.set(7, 17, 15);
  sun.target.position.set(0, 5, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 12, bottom: -10, near: 1, far: 45 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  const scenery = buildScenery();
  scene.add(scenery.root);
  for (const r of ROOMS) {
    const el = document.createElement("div");
    el.textContent = r.name;
    el.style.cssText = "pointer-events:none;font:600 11px Inter,system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.7);border-left:2px solid #ff2b3f;padding:2px 8px;border-radius:3px;white-space:nowrap";
    const o = new CSS2DObject(el);
    o.center.set(r.side < 0 ? 0 : 1, 0.5);
    o.position.set(r.side * (HALF_W - 0.3), r.floor * FLOOR_H + (r.id === "terrace" ? 1.35 : FLOOR_H - 0.55), HALF_D);
    scene.add(o);
  }

  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 140);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.minPolarAngle = 0.9;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.minAzimuthAngle = -0.75;
  controls.maxAzimuthAngle = 0.75;
  controls.minDistance = 4;
  controls.maxDistance = 48;

  // Destino da câmera ao focar/ajustar; o arraste do usuário cancela.
  let glide: { target: THREE.Vector3; dist: number } | null = null;
  const CENTER = new THREE.Vector3(0, (FLOORS * FLOOR_H) / 2 + 0.35, 0);
  const fitDistance = () => {
    const v = THREE.MathUtils.degToRad(camera.fov) / 2;
    const h = (FLOORS * FLOOR_H + 2.1) / 2 / Math.tan(v);
    const w = (HALF_W + 0.9) / (Math.tan(v) * camera.aspect);
    return Math.min(controls.maxDistance, Math.max(h, w) + HALF_D + 0.6);
  };
  const fit = (instant = false) => {
    if (instant) {
      controls.target.copy(CENTER);
      camera.position.copy(CENTER).add(new THREE.Vector3(0.16, 0.13, 1).normalize().multiplyScalar(fitDistance()));
    } else glide = { target: CENTER.clone(), dist: fitDistance() };
  };
  controls.addEventListener("start", () => (glide = null));

  const people = new Map<string, Person>();
  const world: World = {
    scenery,
    elevator: new Elevator(scenery),
    taken: new Set(),
    pois: new Set(),
    now: 0,
    open: null,
    call: null,
    claim(a) {
      const s = pickStation(a.station, world.taken);
      if (s) world.taken.add(s.id);
      return s;
    },
  };

  // Cada pessoa tem o próprio arquivo, carregado uma vez.
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const loading = new Map<string, Promise<void>>();
  let destroyed = false;
  let first = true;
  const sync = (list: OfficeAgent[]) => {
    for (const [id, p] of people) {
      if (!list.some((a) => a.id === id)) {
        p.destroy();
        people.delete(id);
      }
    }
    const jobs = list.map((a) => {
      const p = people.get(a.id);
      if (p) {
        p.update(a);
        return Promise.resolve();
      }
      const running = loading.get(a.id);
      if (running) return running;
      const kind = a.kind.toLowerCase() as (typeof KINDS)[number];
      const job = loader.loadAsync(`/office3d/${kind}.glb`).then(
        (g) => {
          const latest = bridge.lastAgents.find((x) => x.id === a.id);
          if (destroyed || !latest) return;
          const person = new Person(latest, g, KINDS.indexOf(kind), world);
          people.set(a.id, person);
          scene.add(person.root);
        },
        (err: unknown) => console.error("Falha ao carregar o avatar", kind, err),
      ).finally(() => loading.delete(a.id));
      loading.set(a.id, job);
      return job;
    });
    if (first && list.length) {
      first = false;
      void Promise.all(jobs).then(() => !destroyed && bridge.emitUi("ready"));
    }
  };

  // ── Mouse ──
  const ray = new THREE.Raycaster();
  const mouse = new THREE.Vector2();
  const pick = (e: MouseEvent) => {
    const r = renderer.domElement.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    return (ray.intersectObjects([...people.values()].filter((p) => p.root.visible).map((p) => p.hit))[0]?.object.userData.agentId as string | undefined) ?? null;
  };
  let hovered: string | null = null;
  let down = { x: 0, y: 0 };
  const onMove = (e: PointerEvent) => {
    const id = e.buttons ? null : pick(e);
    renderer.domElement.style.cursor = id ? "pointer" : "grab";
    if (id === hovered) return;
    hovered = id;
    const r = renderer.domElement.getBoundingClientRect();
    bridge.emitUi("hover", id ? { id, x: e.clientX - r.left, y: e.clientY - r.top - 18 } : null);
  };
  const onLeave = () => {
    hovered = null;
    bridge.emitUi("hover", null);
  };
  const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
  const onClick = (e: MouseEvent) => {
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    const id = pick(e);
    if (id) bridge.emitUi("click", id);
  };
  const onDbl = (e: MouseEvent) => {
    const id = pick(e);
    if (id) bridge.emitUi("dblclick", id);
  };
  const el = renderer.domElement;
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerleave", onLeave);
  el.addEventListener("pointerdown", onDown);
  el.addEventListener("click", onClick);
  el.addEventListener("dblclick", onDbl);

  const offs = [
    bridge.onGame("sync", sync),
    bridge.onGame("progress", (id, p) => people.get(id)?.setProgress(p)),
    bridge.onGame("celebrate", (id) => people.get(id)?.celebrate()),
    bridge.onGame("zoom", (z) => {
      if (z === "fit") return fit();
      const d = camera.position.distanceTo(controls.target);
      glide = { target: controls.target.clone(), dist: THREE.MathUtils.clamp(d * (z === "in" ? 0.72 : 1.38), controls.minDistance, controls.maxDistance) };
    }),
    bridge.onGame("focus", (id) => {
      const p = people.get(id);
      if (p) glide = { target: p.root.position.clone().add(new THREE.Vector3(0, 0.95, 0)), dist: 7 };
    }),
  ];

  let sized = false;
  const resize = () => {
    const w = parent.clientWidth || 800;
    const h = parent.clientHeight || 450;
    renderer.setSize(w, h, false);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (!sized) fit(true);
    sized = true;
  };
  const ro = new ResizeObserver(resize);
  ro.observe(parent);
  resize();

  // Só desenha quando o escritório está visível na tela.
  let visible = true;
  const io = new IntersectionObserver(([e]) => (visible = !!e?.isIntersecting));
  io.observe(parent);

  // A sombra muda devagar: atualizar a cada 3 quadros poupa muito a placa de vídeo.
  renderer.shadowMap.autoUpdate = false;
  let frame = 0;
  // Qualidade automática: em computadores sem placa de vídeo, reduz resolução, sombras e quadros.
  let slow = 0;
  let measured = 0;
  let total = 0;
  let skipUntil = 0;
  const clock = new THREE.Clock();
  const dir = new THREE.Vector3();
  renderer.setAnimationLoop(() => {
    if (performance.now() < skipUntil) return;
    const raw = clock.getDelta();
    const dt = Math.min(raw, 0.25);
    if (!visible) return;
    if (slow < 2 && people.size && raw < 3 && ++measured > 3) {
      total += raw;
      if (measured >= 11) {
        if (total / 8 > 0.055) {
          slow++;
          renderer.setPixelRatio(slow === 1 ? 0.75 : 0.5);
          renderer.shadowMap.enabled = false;
          sun.castShadow = false;
          resize();
        }
        measured = total = 0;
      }
    }
    if (slow === 2) skipUntil = performance.now() + 250;
    world.now += dt;
    for (const p of people.values()) p.tick(dt, world.now);
    world.elevator.doors(dt, world.open);
    if (glide) {
      const k = Math.min(1, dt * 4);
      dir.copy(camera.position).sub(controls.target);
      const len = dir.length();
      const nextLen = len + (glide.dist - len) * k;
      controls.target.lerp(glide.target, k);
      camera.position.copy(controls.target).add(dir.setLength(nextLen));
      if (Math.abs(glide.dist - nextLen) < 0.02 && controls.target.distanceTo(glide.target) < 0.02) glide = null;
    }
    controls.target.set(THREE.MathUtils.clamp(controls.target.x, -HALF_W, HALF_W), THREE.MathUtils.clamp(controls.target.y, 0.5, FLOORS * FLOOR_H), THREE.MathUtils.clamp(controls.target.z, -HALF_D, HALF_D));
    controls.update();
    renderer.shadowMap.needsUpdate = frame++ % 3 === 0;
    renderer.render(scene, camera);
    labels.render(scene, camera);
  });

  if (bridge.lastAgents.length) sync(bridge.lastAgents);
  if (import.meta.env.DEV) (window as unknown as { __building?: unknown }).__building = { people, camera, controls, world };

  return {
    destroy() {
      destroyed = true;
      renderer.setAnimationLoop(null);
      offs.forEach((o) => o());
      ro.disconnect();
      io.disconnect();
      people.forEach((p) => p.destroy());
      controls.dispose();
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
            (m as THREE.MeshStandardMaterial).map?.dispose();
            (m as THREE.Material).dispose();
          }
        }
      });
      pmrem.dispose();
      renderer.dispose();
      el.remove();
      labels.domElement.remove();
    },
  };
}
