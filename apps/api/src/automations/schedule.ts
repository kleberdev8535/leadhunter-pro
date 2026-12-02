/** Cálculo de horários no fuso de Brasília (esperas, janelas de envio, dias da semana). */
const TZ = "America/Sao_Paulo";
const fmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short", hourCycle: "h23" });
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

export function toLocal(d: Date): LocalParts {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { year: +p.year!, month: +p.month!, day: +p.day!, hour: +p.hour!, minute: +p.minute!, second: +p.second!, weekday: WEEKDAYS.indexOf(p.weekday!) };
}

/** Horário local de Brasília → instante UTC. */
export function fromLocal(year: number, month: number, day: number, hour = 0, minute = 0): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const l = toLocal(new Date(guess));
  const asUtc = Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute);
  return new Date(guess + (guess - asUtc));
}

const addLocalDays = (p: LocalParts, days: number) => {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

export interface Window {
  /** Dias permitidos (0 = domingo). Vazio = todos. */
  weekdays?: number[];
  startHour?: number;
  endHour?: number;
}

/** Primeiro instante >= t que cai dentro da janela (dias da semana + faixa de horas). */
export function fitWindow(t: Date, w: Window): Date {
  const days = w.weekdays?.length ? w.weekdays : [0, 1, 2, 3, 4, 5, 6];
  const start = w.startHour ?? 0;
  const end = w.endHour ?? 24;
  let cur = t;
  for (let i = 0; i < 15; i++) {
    const l = toLocal(cur);
    const dayOk = days.includes(l.weekday);
    if (dayOk && l.hour >= start && l.hour < end) return cur;
    if (dayOk && l.hour < start) return fromLocal(l.year, l.month, l.day, start, 0);
    const next = addLocalDays(l, 1);
    cur = fromLocal(next.year, next.month, next.day, start, 0);
  }
  return cur;
}

export const UNIT_MS: Record<string, number> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** Fim de uma espera do módulo "Aguardar". */
export function waitUntil(cfg: { mode?: string; amount?: number; unit?: string; time?: string; weekdays?: number[]; windowStart?: number; windowEnd?: number }, from = new Date()): Date {
  let t: Date;
  if (cfg.mode === "until_time") {
    const [h, m] = (cfg.time ?? "09:00").split(":").map(Number);
    const l = toLocal(from);
    t = fromLocal(l.year, l.month, l.day, h ?? 9, m ?? 0);
    if (t <= from) {
      const n = addLocalDays(l, 1);
      t = fromLocal(n.year, n.month, n.day, h ?? 9, m ?? 0);
    }
    // Dias permitidos: avança dia a dia mantendo o horário.
    const days = cfg.weekdays?.length ? cfg.weekdays : null;
    for (let i = 0; days && i < 8 && !days.includes(toLocal(t).weekday); i++) {
      const n = addLocalDays(toLocal(t), 1);
      t = fromLocal(n.year, n.month, n.day, h ?? 9, m ?? 0);
    }
    return t;
  }
  t = new Date(from.getTime() + (cfg.amount ?? 1) * (UNIT_MS[cfg.unit ?? "hours"] ?? UNIT_MS.hours!));
  return fitWindow(t, { weekdays: cfg.weekdays, startHour: cfg.windowStart, endHour: cfg.windowEnd });
}

/** Horário comercial da organização (Configurações → Prospecção). */
export function businessWindow(cfg: { sendHourStart: number; sendHourEnd: number; sendWeekends: boolean }): Window {
  return { weekdays: cfg.sendWeekends ? [] : [1, 2, 3, 4, 5], startHour: cfg.sendHourStart, endHour: cfg.sendHourEnd };
}

/** Meia-noite de amanhã (horário local) — usado quando o limite diário de mensagens é atingido. */
export function startOfNextLocalDay(from = new Date()): Date {
  const n = addLocalDays(toLocal(from), 1);
  return fromLocal(n.year, n.month, n.day, 0, 0);
}
