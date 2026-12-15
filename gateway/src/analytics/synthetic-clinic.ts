/**
 * Синтетический сценарий кабинета руководителя (решение пользователя 15.12): пока полномочия руководителя не подтверждены
 * заказчиком, роль видит только вымышленные агрегаты. Чистые функции: ни MyDoc, ни хранилище шлюза, ни время суток не
 * используются, кроме даты начала периода. Данные детерминированы по периоду и филиалу (seed), сумма по филиалам равна
 * показателю «Все филиалы». Потенциальные потери и эффект Nexus — оценка, не выручка и не доказательство причины.
 */
import type {
  ClinicIntelMetric,
  ClinicIntelPeriod,
  ClinicIntelService,
  ClinicIntelSpecialty,
  ClinicIntelSynthetic,
  ClinicIntelligence,
  ISODate,
} from '../../../contracts/api.ts';
import { todayAlmaty } from '../mydoc/mappers.ts';
import { PERIOD_DAYS, periodWindow } from './clinic-intelligence.ts';

/** Вымышленные филиалы: идентификаторы не пересекаются с настоящими филиалами MyDoc. */
export const SYNTHETIC_BRANCHES = [
  { branchId: 101, name: 'Филиал А', size: 1 },
  { branchId: 102, name: 'Филиал Б', size: 0.7 },
  { branchId: 103, name: 'Филиал В', size: 0.45 },
] as const;
export const isSyntheticBranch = (id: number) => SYNTHETIC_BRANCHES.some((b) => b.branchId === id);

const DAY_MS = 86400_000;
const KINDS = [
  { kind: 'diagnostic', w: 0.38 },
  { kind: 'followup', w: 0.27 },
  { kind: 'procedure', w: 0.2 },
  { kind: 'consult', w: 0.15 },
] as const;
const SERVICES: Array<{ service: ClinicIntelService; w: number; price: number }> = [
  { service: 'first_visit', w: 0.26, price: 9000 },
  { service: 'followup', w: 0.22, price: 6500 },
  { service: 'ecg', w: 0.12, price: 4500 },
  { service: 'uzi', w: 0.16, price: 8000 },
  { service: 'blood_panel', w: 0.17, price: 5500 },
  { service: 'mri', w: 0.07, price: 32000 },
];
const SPECIALTIES: Array<{ specialty: ClinicIntelSpecialty; base: number }> = [
  { specialty: 'therapist', base: 4 },
  { specialty: 'cardio', base: 2 },
  { specialty: 'neuro', base: 2 },
  { specialty: 'ent', base: 2 },
  { specialty: 'ultrasound', base: 2 },
  { specialty: 'lab', base: 2 },
];

/* ───────────── детерминированный генератор ───────────── */

function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
function rng(seed: string) {
  let a = seedOf(seed);
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { range: (lo: number, hi: number) => lo + (hi - lo) * next() };
}
const r1 = (v: number) => Math.round(v * 10) / 10;
const pct = (a: number, b: number) => (b > 0 ? Math.round((100 * a) / b) : 0);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const addDays = (iso: ISODate, n: number): ISODate => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const weekday = (iso: ISODate) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const addArr = (a: number[], b: number[]) => a.map((v, i) => v + (b[i] ?? 0));

/* ───────────── расчёт по одному филиалу ───────────── */

interface Stage { recommended: number; confirmed: number; booked: number; attended: number }
interface BranchPeriod {
  days: ISODate[];
  daily: { booked: number[]; attended: number[]; lost: number[]; recovered: number[] };
  routes: Stage[];
  cancelled: number;
  noShow: number;
  recovered: number;
  serviceBookings: number[];
  remindersSent: number;
  remindersToBooking: number;
  daysToBookSum: number;
  withoutPatients: number;
  withoutAttended: number;
  waitSum: number;
  onTimeSum: number;
  ratingSum: number;
  ratingCount: number;
}

function genPeriod(period: ClinicIntelPeriod, branch: (typeof SYNTHETIC_BRANCHES)[number], days: ISODate[], tag: string): BranchPeriod {
  const g = rng(`${period}:${branch.branchId}:${tag}`);
  const n = days.length;
  const daily = { booked: Array<number>(n).fill(0), attended: Array<number>(n).fill(0), lost: Array<number>(n).fill(0), recovered: Array<number>(n).fill(0) };
  let cancelled = 0;
  let noShow = 0;
  const routes: Stage[] = KINDS.map(() => ({ recommended: 0, confirmed: 0, booked: 0, attended: 0 }));
  KINDS.forEach((k, ki) => {
    days.forEach((d, i) => {
      const wd = weekday(d);
      const wf = wd === 0 ? 0.45 : wd === 6 ? 0.7 : 1;
      const rec = Math.round(g.range(28, 40) * branch.size * k.w * wf * 2.2);
      const conf = Math.round(rec * g.range(0.8, 0.9));
      const book = Math.round(conf * g.range(0.66, 0.76));
      const att = Math.round(book * g.range(0.74, 0.82));
      const canc = Math.min(book - att, Math.round(book * g.range(0.08, 0.12)));
      const ns = Math.min(book - att - canc, Math.round(book * g.range(0.04, 0.08)));
      const lost = canc + ns;
      const recov = Math.min(lost, Math.round(lost * g.range(0.4, 0.55)));
      const r = routes[ki]!;
      r.recommended += rec; r.confirmed += conf; r.booked += book; r.attended += att;
      cancelled += canc; noShow += ns;
      daily.booked[i]! += book; daily.attended[i]! += att; daily.lost[i]! += lost; daily.recovered[i]! += recov;
    });
  });
  const booked = sum(daily.booked);
  const attended = sum(daily.attended);
  const recovered = sum(daily.recovered);
  // Услуги: доли с небольшим разбросом, остаток — в первую услугу, чтобы сумма равнялась числу записей.
  const jitter = SERVICES.map((s) => s.w * g.range(0.9, 1.1));
  const jt = sum(jitter);
  const serviceBookings = jitter.map((j) => Math.floor((booked * j) / jt));
  serviceBookings[0]! += booked - sum(serviceBookings);
  const remindersSent = Math.round(sum(routes.map((r) => r.confirmed)) * g.range(1.4, 1.6));
  const remindersToBooking = Math.min(remindersSent, Math.round(booked * g.range(0.5, 0.6)));
  const patients = Math.round(sum(routes.map((r) => r.confirmed)) * 0.86);
  const withoutPatients = Math.round(patients * g.range(1.2, 1.6));
  const withoutAttended = Math.round(withoutPatients * (attended / Math.max(1, booked) - g.range(0.1, 0.16)));
  return {
    days, daily, routes, cancelled, noShow, recovered, serviceBookings, remindersSent, remindersToBooking,
    daysToBookSum: g.range(2.6, 4.2) * booked, withoutPatients, withoutAttended,
    waitSum: g.range(9, 17) * attended, onTimeSum: g.range(80, 92) * attended, ratingSum: g.range(4.3, 4.8) * attended,
    ratingCount: Math.round(attended * 0.35),
  };
}

interface BranchNow {
  open: { overdueOver14: number; overdue: number; dueSoon: number; later: number; conditional: number };
  avgPrice: number;
  /** [специальность][день] */
  doctors: number[];
  capacity: number[][];
  booked: number[][];
}

function genNow(branch: (typeof SYNTHETIC_BRANCHES)[number], horizon: ISODate[]): BranchNow {
  const g = rng(`now:${branch.branchId}`);
  const s = branch.size;
  const open = {
    overdueOver14: Math.round(g.range(8, 14) * s),
    overdue: Math.round(g.range(10, 18) * s),
    dueSoon: Math.round(g.range(20, 30) * s),
    later: Math.round(g.range(25, 38) * s),
    conditional: Math.round(g.range(6, 11) * s),
  };
  const doctors = SPECIALTIES.map((sp) => Math.max(1, Math.round(sp.base * s)));
  const capacity = doctors.map((k) => horizon.map((d) => k * (weekday(d) === 0 ? 0 : weekday(d) === 6 ? 5 : 8)));
  const booked = capacity.map((row) => row.map((c) => Math.round(c * g.range(0.5, 0.97) * 2) / 2));
  return { open, avgPrice: Math.round(g.range(85, 115)) * 100, doctors, capacity, booked };
}

/* ───────────── сборка ответа ───────────── */

const m = (value: number, scope: ClinicIntelMetric['scope']): ClinicIntelMetric => ({ value, source: 'mock', scope });

export interface SyntheticInput {
  period: ClinicIntelPeriod;
  branchId: number | null;
  nowMs: number;
  tenantId: string;
}

export function buildSyntheticClinic(input: SyntheticInput): ClinicIntelligence {
  const { period, branchId, nowMs, tenantId } = input;
  const window = periodWindow(period, nowMs);
  const n = PERIOD_DAYS[period];
  const days = Array.from({ length: n }, (_, i) => addDays(window.from, i));
  const today = todayAlmaty(nowMs);
  const horizon = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const scope = SYNTHETIC_BRANCHES.filter((b) => branchId === null || b.branchId === branchId);

  const cur = scope.map((b) => ({ b, p: genPeriod(period, b, days, 'cur'), prev: genPeriod(period, b, days, 'prev'), now: genNow(b, horizon) }));
  const tot = (pick: (p: BranchPeriod) => number, which: 'p' | 'prev' = 'p') => sum(cur.map((c) => pick(c[which])));
  const stage = (p: BranchPeriod): Stage => p.routes.reduce((a, r) => ({ recommended: a.recommended + r.recommended, confirmed: a.confirmed + r.confirmed, booked: a.booked + r.booked, attended: a.attended + r.attended }), { recommended: 0, confirmed: 0, booked: 0, attended: 0 });
  const stageTot = (which: 'p' | 'prev' = 'p') => cur.reduce((a, c) => { const s = stage(c[which]); return { recommended: a.recommended + s.recommended, confirmed: a.confirmed + s.confirmed, booked: a.booked + s.booked, attended: a.attended + s.attended }; }, { recommended: 0, confirmed: 0, booked: 0, attended: 0 });
  const f = stageTot();
  const cancelled = tot((p) => p.cancelled);
  const noShow = tot((p) => p.noShow);
  const recovered = tot((p) => p.recovered);
  const open = {
    overdueOver14: sum(cur.map((c) => c.now.open.overdueOver14)),
    overdue: sum(cur.map((c) => c.now.open.overdue)),
    dueSoon: sum(cur.map((c) => c.now.open.dueSoon)),
    later: sum(cur.map((c) => c.now.open.later)),
    conditional: sum(cur.map((c) => c.now.open.conditional)),
  };
  const patients = Math.round(f.confirmed * 0.86);
  const returned = Math.min(patients, Math.round(f.attended * 0.88));

  // Загрузка по специальностям и дням: расписание, специалисты, свободные окна считаются из одной матрицы.
  const capBySpec = SPECIALTIES.map((_, si) => sum(cur.map((c) => sum(c.now.capacity[si]!))));
  const bookBySpec = SPECIALTIES.map((_, si) => sum(cur.map((c) => sum(c.now.booked[si]!))));
  const specialists: ClinicIntelSynthetic['specialists'] = SPECIALTIES.map((sp, si) => ({
    specialty: sp.specialty,
    doctors: sum(cur.map((c) => c.now.doctors[si]!)),
    capacityHours: r1(capBySpec[si]!),
    bookedHours: r1(bookBySpec[si]!),
    freeHours: r1(capBySpec[si]! - bookBySpec[si]!),
    loadPct: pct(bookBySpec[si]!, capBySpec[si]!),
  }));
  const freeWindows = horizon.map((day, di) => {
    const free = sum(cur.map((c) => sum(c.now.capacity.map((row, si) => row[di]! - c.now.booked[si]![di]!))));
    return { day, windows: Math.round(free * 2), hours: r1(free) };
  });
  const branchSchedule = (c: (typeof cur)[number]) => {
    const cap = sum(c.now.capacity.map(sum));
    const bk = sum(c.now.booked.map(sum));
    return { cap, bk, free: cap - bk };
  };
  const schedule = cur.map((c) => {
    const s = branchSchedule(c);
    return {
      branchId: c.b.branchId, name: c.b.name,
      appointments: m(Math.round(s.bk * 1.6), 'ahead'), bookedHours: m(r1(s.bk), 'ahead'),
      capacityHours: m(r1(s.cap), 'ahead'), freeHours: m(r1(s.free), 'ahead'), loadPct: m(pct(s.bk, s.cap), 'ahead'),
    };
  });

  const prevStage = stageTot('prev');
  const lostOf = (p: BranchPeriod) => p.cancelled + p.noShow;
  const price = (si: number) => SERVICES[si]!.price;
  const services = SERVICES.map((s, si) => {
    const bookings = sum(cur.map((c) => c.p.serviceBookings[si]!));
    const prev = sum(cur.map((c) => c.prev.serviceBookings[si]!));
    return { service: s.service, bookings, sharePct: pct(bookings, f.booked), trendPct: prev > 0 ? Math.round((100 * (bookings - prev)) / prev) : 0, price: price(si) };
  }).sort((a, b) => b.bookings - a.bookings);

  const lossBy = (c: (typeof cur)[number]) => {
    const lost = lostOf(c.p);
    const unrec = Math.max(0, lost - c.p.recovered);
    const cancelledUn = lost > 0 ? Math.round((unrec * c.p.cancelled) / lost) : 0;
    const p = c.now.avgPrice;
    return { cancelled: cancelledUn * p, noShow: (unrec - cancelledUn) * p, overdue: (c.now.open.overdueOver14 + c.now.open.overdue) * p };
  };
  const byReason = cur.reduce((a, c) => { const l = lossBy(c); return { cancelled: a.cancelled + l.cancelled, noShow: a.noShow + l.noShow, overdue: a.overdue + l.overdue }; }, { cancelled: 0, noShow: 0, overdue: 0 });
  const potentialSteps = open.overdueOver14 + open.overdue + open.dueSoon + open.later;
  const potentialValue = sum(cur.map((c) => (c.now.open.overdueOver14 + c.now.open.overdue + c.now.open.dueSoon + c.now.open.later) * c.now.avgPrice));

  const withPatients = patients;
  const withPct = pct(f.attended, f.booked);
  const withoutPatients = tot((p) => p.withoutPatients);
  const withoutPct = pct(tot((p) => p.withoutAttended), withoutPatients);

  const synthetic: ClinicIntelSynthetic = {
    kind: 'synthetic_scenario',
    trend: {
      days,
      booked: cur.reduce((a, c) => addArr(a, c.p.daily.booked), Array<number>(n).fill(0)),
      attended: cur.reduce((a, c) => addArr(a, c.p.daily.attended), Array<number>(n).fill(0)),
      lost: cur.reduce((a, c) => addArr(a, c.p.daily.lost), Array<number>(n).fill(0)),
      recovered: cur.reduce((a, c) => addArr(a, c.p.daily.recovered), Array<number>(n).fill(0)),
    },
    previous: { booked: prevStage.booked, attended: prevStage.attended, lost: tot(lostOf, 'prev'), recovered: tot((p) => p.recovered, 'prev') },
    routes: KINDS.map((k, ki) => ({
      kind: k.kind,
      recommended: sum(cur.map((c) => c.p.routes[ki]!.recommended)),
      confirmed: sum(cur.map((c) => c.p.routes[ki]!.confirmed)),
      booked: sum(cur.map((c) => c.p.routes[ki]!.booked)),
      attended: sum(cur.map((c) => c.p.routes[ki]!.attended)),
    })),
    branchCompare: cur.map((c) => {
      const s = stage(c.p);
      const sc = branchSchedule(c);
      return { branchId: c.b.branchId, name: c.b.name, booked: s.booked, attended: s.attended, lost: lostOf(c.p), recovered: c.p.recovered, attendedPct: pct(s.attended, s.booked), loadPct: pct(sc.bk, sc.cap), freeHours: r1(sc.free) };
    }),
    specialists,
    freeWindows,
    services,
    care: {
      remindersSent: tot((p) => p.remindersSent),
      remindersToBooking: tot((p) => p.remindersToBooking),
      avgDaysToBook: r1(tot((p) => p.daysToBookSum) / Math.max(1, f.booked)),
      closedStepsPct: pct(f.attended, f.recommended),
    },
    lossEstimate: { value: byReason.cancelled + byReason.noShow + byReason.overdue, currency: 'KZT', kind: 'estimate_not_revenue', byReason },
    nexusEffect: {
      withCare: { patients: withPatients, attendedPct: withPct },
      withoutCare: { patients: withoutPatients, attendedPct: withoutPct },
      liftPp: withPct - withoutPct,
      recoveredVisits: recovered,
      method: 'cohort_comparison_illustrative',
    },
    quality: {
      avgWaitMin: Math.round(tot((p) => p.waitSum) / Math.max(1, f.attended)),
      onTimeStartPct: Math.round(tot((p) => p.onTimeSum) / Math.max(1, f.attended)),
      ratingAvg: r1(tot((p) => p.ratingSum) / Math.max(1, f.attended)),
      ratingCount: tot((p) => p.ratingCount),
    },
  };

  return {
    contour: { testStand: true, mode: 'synthetic' },
    clinic: { tenantId, name: 'Вымышленная клиника' },
    branches: SYNTHETIC_BRANCHES.map((b) => ({ branchId: b.branchId, name: b.name })),
    branchId,
    period: { key: period, from: window.from, to: window.to },
    // Время генерации не используется в расчёте: детерминированность проверяется по остальным полям.
    generatedAt: new Date(nowMs).toISOString(),
    funnel: { recommended: m(f.recommended, 'period'), confirmed: m(f.confirmed, 'period'), booked: m(f.booked, 'period'), attended: m(f.attended, 'period') },
    lostVisits: { cancelled: m(cancelled, 'period'), noShow: m(noShow, 'period'), recovered: m(recovered, 'period') },
    openSteps: {
      overdueOver14: m(open.overdueOver14, 'now'), overdue: m(open.overdue, 'now'), dueSoon: m(open.dueSoon, 'now'),
      later: m(open.later, 'now'), conditional: m(open.conditional, 'now'),
    },
    returning: { patients: m(patients, 'period'), returned: m(returned, 'period') },
    potential: { value: potentialValue, currency: 'KZT', steps: potentialSteps, source: 'mock', scope: 'now', kind: 'estimate_not_revenue' },
    schedule,
    limits: ['synthetic_only'],
    synthetic,
  };
}
