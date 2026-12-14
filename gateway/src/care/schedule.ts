/**
 * Nexus Smart Schedule: подбор порядка и времени записей по шагам, которые врач уже подтвердил.
 *
 * Чистые функции без сети: на входе шаги и свободные окна, которые шлюз получил из MyDoc, на выходе — варианты плана.
 * Алгоритм простой и объяснимый: топологический порядок по `after`, затем срок; для каждого варианта — жадный выбор слота.
 *
 * Медицинская безопасность:
 * - порядок врача не меняем: шаг с `after` стоит строго позже всех своих предшественников (минимум следующий день);
 * - сроки врача не расширяем: окно — [max(сегодня, dueFrom), dueTo]; просроченный шаг ставим как можно раньше с пометкой;
 * - цена и выгода клиники в выбор не входят;
 * - ничего не записываем: это только предложение.
 */
import type { CareScheduleSkipped, CareScheduleVariant, CareScheduleVisit, ISODate } from '../../../contracts/api.ts';
import { ALMATY_OFFSET_SEC, todayAlmaty } from '../mydoc/mappers.ts';

export type VariantKey = CareScheduleVariant['key'];
export type Prefer = 'morning' | 'afternoon' | 'evening';

/** Не предлагаем время раньше, чем «сейчас + 2 часа». */
export const LEAD_MIN = 120;
/** Минимальный промежуток между двумя визитами одного дня. */
export const GAP_MIN = 15;
/** Шаг сетки начала приёма. */
export const GRID_MIN = 15;
/** Предпочтительное время подходит, если не отодвигает шаг больше чем на столько дней от самого раннего. */
export const PREFER_SLACK_DAYS = 3;

export const VARIANT_TITLES: Record<VariantKey, string> = {
  fastest: 'Быстрее',
  fewest_trips: 'Меньше поездок',
  convenient: 'Удобнее по времени',
};
const PREFER_TEXT: Record<Prefer, string> = { morning: 'утром', afternoon: 'днём', evening: 'вечером' };

export interface ScheduleStep {
  id: string;
  title: string;
  serviceId: number;
  serviceName: string;
  branchId: number;
  dueFrom: ISODate | null;
  dueTo: ISODate | null;
  /** Срок уже прошёл: ставим как можно раньше, с пометкой. */
  overdue: boolean;
  /** Шаги, результаты которых нужны до этого (только из того же плана). */
  after: string[];
  /** День ближайшей уже существующей записи по предшественникам (если предшественник записан, но ещё не выполнен). */
  afterBookedDay?: ISODate | null;
}

/** Свободное время врача в один день. Окна — в минутах от полуночи. */
export interface Offer {
  day: ISODate;
  doctorId: number;
  doctorName: string;
  durationMin: number;
  windows: Array<{ from: number; to: number }>;
}

export interface Unplaced {
  stepId: string;
  reason: Extract<CareScheduleSkipped['reason'], 'no_slots' | 'dependency'>;
  text: string;
}

export interface VariantResult {
  key: VariantKey;
  visits: CareScheduleVisit[];
  unplaced: Unplaced[];
  notes: string[];
}

export interface PlanInput {
  steps: ScheduleStep[];
  offers: ReadonlyMap<string, Offer[]>;
  /** Открытые шаги, которые не планируем (условие, нет услуги…): id → название. Зависимые от них шаги тоже не планируем. */
  blocked?: ReadonlyMap<string, string>;
  nowMs: number;
  prefer?: Prefer;
}

/* ───────────── Даты ───────────── */

const dayNum = (iso: ISODate) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
export function addDays(iso: ISODate, n: number): ISODate {
  return new Date((dayNum(iso) + n) * 86_400_000).toISOString().slice(0, 10);
}
export const maxDay = (a: ISODate, b: ISODate) => (a >= b ? a : b);
export function minToHHMM(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
/** Минуты с начала эпохи по Алматы: день и время дня в одном числе. */
const absMin = (day: ISODate, min: number) => dayNum(day) * 1440 + min;
function nowAbsMin(nowMs: number): number {
  return Math.floor((nowMs / 1000 + ALMATY_OFFSET_SEC) / 60);
}

/* ───────────── Порядок ───────────── */

/**
 * Топологический порядок по `after`; среди готовых — просроченные и ближайшие по сроку раньше, затем по id.
 * Ссылки на шаги вне списка игнорируются. Цикл (в данных врача его быть не должно) разрывается по сроку.
 */
export function orderSteps(steps: ScheduleStep[]): ScheduleStep[] {
  const ids = new Set(steps.map((s) => s.id));
  const key = (s: ScheduleStep) => `${s.overdue ? 0 : 1}|${s.dueTo ?? '9999-12-31'}|${s.dueFrom ?? ''}|${s.id}`;
  const left = new Map(steps.map((s) => [s.id, s]));
  const done = new Set<string>();
  const out: ScheduleStep[] = [];
  while (left.size > 0) {
    const ready = [...left.values()].filter((s) => s.after.every((a) => !ids.has(a) || done.has(a)));
    const pool = (ready.length ? ready : [...left.values()]).sort((a, b) => key(a).localeCompare(key(b)));
    const next = pool[0];
    out.push(next);
    done.add(next.id);
    left.delete(next.id);
  }
  return out;
}

/** Все шаги, которые прямо или косвенно ждут этот. */
function descendantsOf(id: string, steps: ScheduleStep[]): Set<string> {
  const out = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const s of steps) if (s.after.includes(cur) && !out.has(s.id)) (out.add(s.id), stack.push(s.id));
  }
  return out;
}

/* ───────────── Выбор слота ───────────── */

interface Candidate {
  day: ISODate;
  start: number;
  doctorId: number;
  doctorName: string;
  durationMin: number;
}

interface Placed {
  stepId: string;
  day: ISODate;
  start: number;
  end: number;
}

function candidatesFor(offers: Offer[], low: ISODate, high: ISODate | null, placed: Placed[], minAbs: number): Candidate[] {
  const out: Candidate[] = [];
  for (const o of offers) {
    if (o.day < low || (high && o.day > high)) continue;
    const dayBusy = placed.filter((p) => p.day === o.day);
    for (const w of o.windows) {
      for (let start = Math.ceil(w.from / GRID_MIN) * GRID_MIN; start + o.durationMin <= w.to; start += GRID_MIN) {
        if (absMin(o.day, start) < minAbs) continue;
        const end = start + o.durationMin;
        // Визиты не пересекаются и между ними не меньше GAP_MIN.
        if (dayBusy.some((p) => !(start >= p.end + GAP_MIN || end + GAP_MIN <= p.start))) continue;
        out.push({ day: o.day, start, doctorId: o.doctorId, doctorName: o.doctorName, durationMin: o.durationMin });
      }
    }
  }
  return out;
}

const byTime = (a: Candidate, b: Candidate) => a.day.localeCompare(b.day) || a.start - b.start || a.doctorId - b.doctorId;
const earliest = (c: Candidate[]) => [...c].sort(byTime)[0];

function bandOf(start: number): Prefer {
  return start < 12 * 60 ? 'morning' : start < 17 * 60 ? 'afternoon' : 'evening';
}

/**
 * Один вариант плана.
 * - fastest: каждый шаг — на самое раннее свободное время.
 * - fewest_trips: сначала дни, в которые уже стоят другие визиты; иначе — день, где окна есть у наибольшего числа
 *   остальных шагов (без тех, что обязаны идти позже этого).
 * - convenient: самое раннее время нужной части дня, если оно не дальше чем на PREFER_SLACK_DAYS от самого раннего окна.
 */
export function planVariant(input: PlanInput, key: VariantKey): VariantResult {
  const { steps, offers, nowMs } = input;
  const blocked = input.blocked ?? new Map<string, string>();
  const today = todayAlmaty(nowMs);
  const minAbs = nowAbsMin(nowMs) + LEAD_MIN;
  const ordered = orderSteps(steps);
  const titleOf = new Map(steps.map((s) => [s.id, s.title]));
  const placed: Placed[] = [];
  const chosen = new Map<string, Candidate>();
  const unplaced: Unplaced[] = [];
  const fallback: string[] = [];

  for (const step of ordered) {
    const blockedBy = step.after.filter((a) => blocked.has(a));
    if (blockedBy.length) {
      unplaced.push({ stepId: step.id, reason: 'dependency', text: `Сначала нужен шаг «${blocked.get(blockedBy[0])}» — он пока не запланирован, поэтому и этот ждёт.` });
      continue;
    }
    const lost = step.after.filter((a) => titleOf.has(a) && !chosen.has(a));
    if (lost.length) {
      unplaced.push({ stepId: step.id, reason: 'dependency', text: `Сначала нужен шаг «${titleOf.get(lost[0])}» — для него не нашлось времени, поэтому и этот не планируем.` });
      continue;
    }
    // Не раньше срока врача, не раньше сегодняшнего дня и строго позже всех предшественников.
    let low = maxDay(today, step.dueFrom ?? today);
    for (const a of step.after) {
      const pred = chosen.get(a);
      if (pred) low = maxDay(low, addDays(pred.day, 1));
    }
    if (step.afterBookedDay) low = maxDay(low, addDays(step.afterBookedDay, 1));
    const high = step.overdue ? null : step.dueTo;
    const cands = candidatesFor(offers.get(step.id) ?? [], low, high, placed, minAbs);
    if (cands.length === 0) {
      unplaced.push({ stepId: step.id, reason: 'no_slots', text: 'В пределах срока у врачей филиала нет свободного времени.' });
      continue;
    }
    let pick: Candidate;
    if (key === 'fewest_trips') {
      const used = new Set(placed.map((p) => p.day));
      const inUsed = cands.filter((c) => used.has(c.day));
      if (inUsed.length) pick = earliest(inUsed);
      else {
        const later = descendantsOf(step.id, steps);
        const others = steps.filter((s) => s.id !== step.id && !chosen.has(s.id) && !later.has(s.id));
        const days = [...new Set(cands.map((c) => c.day))];
        const score = (d: ISODate) => others.filter((s) => (offers.get(s.id) ?? []).some((o) => o.day === d)).length;
        const best = days.sort((a, b) => score(b) - score(a) || a.localeCompare(b))[0];
        pick = earliest(cands.filter((c) => c.day === best));
      }
    } else if (key === 'convenient' && input.prefer) {
      const first = earliest(cands);
      const limit = addDays(first.day, PREFER_SLACK_DAYS);
      const inBand = cands.filter((c) => bandOf(c.start) === input.prefer && c.day <= limit);
      if (inBand.length) pick = earliest(inBand);
      else (pick = first, fallback.push(step.title));
    } else pick = earliest(cands);
    chosen.set(step.id, pick);
    placed.push({ stepId: step.id, day: pick.day, start: pick.start, end: pick.start + pick.durationMin });
  }

  const visits: CareScheduleVisit[] = [];
  for (const step of steps) {
    const c = chosen.get(step.id);
    if (!c) continue;
    visits.push({
      stepId: step.id, title: step.title, serviceId: step.serviceId, serviceName: step.serviceName, branchId: step.branchId,
      doctorId: c.doctorId, doctorName: c.doctorName, day: c.day, timeFrom: minToHHMM(c.start), timeTo: minToHHMM(c.start + c.durationMin), durationMin: c.durationMin,
    });
  }
  visits.sort((a, b) => a.day.localeCompare(b.day) || a.timeFrom.localeCompare(b.timeFrom));

  const notes: string[] = [];
  for (const step of ordered) {
    const c = chosen.get(step.id);
    if (!c) continue;
    if (step.overdue) notes.push(`«${step.title}»: срок уже прошёл, уточните у врача. Время подобрано как можно раньше.`);
    const preds = step.after.filter((a) => chosen.has(a)).map((a) => titleOf.get(a)!);
    if (preds.length) notes.push(`«${step.title}»: результаты нужны до приёма — после «${preds.join('», «')}», не раньше следующего дня.`);
    else if (step.afterBookedDay) notes.push(`«${step.title}»: после уже записанного шага, не раньше следующего дня.`);
  }
  if (key === 'convenient' && input.prefer) {
    notes.push(`Время ${PREFER_TEXT[input.prefer]} там, где оно есть в пределах срока.`);
    if (fallback.length) notes.push(`В удобное время окон нет, поставлено ближайшее: «${fallback.join('», «')}».`);
  }
  return { key, visits, unplaced, notes };
}

function summarize(r: VariantResult): CareScheduleVariant | null {
  if (r.visits.length === 0) return null;
  const days = [...new Set(r.visits.map((v) => v.day))].sort();
  return { key: r.key, title: VARIANT_TITLES[r.key], visits: r.visits, trips: days.length, firstDay: days[0], lastDay: days[days.length - 1], notes: r.notes };
}

const sameVisits = (a: CareScheduleVisit[], b: CareScheduleVisit[]) =>
  a.length === b.length && a.every((v, i) => v.stepId === b[i].stepId && v.day === b[i].day && v.timeFrom === b[i].timeFrom && v.doctorId === b[i].doctorId);

/**
 * Варианты плана и шаги, которые поставить не удалось. «Меньше поездок» никогда не хуже «Быстрее» по числу дней:
 * если жадный выбор дал больше, берём раскладку «Быстрее». «Удобнее» строится только с prefer.
 */
export function buildSchedule(input: PlanInput): { variants: CareScheduleVariant[]; unplaced: Unplaced[] } {
  const fastest = planVariant(input, 'fastest');
  let fewest = planVariant(input, 'fewest_trips');
  const days = (r: VariantResult) => new Set(r.visits.map((v) => v.day)).size;
  if (fewest.visits.length < fastest.visits.length || days(fewest) > days(fastest)) fewest = { ...fastest, key: 'fewest_trips', notes: [...fastest.notes] };
  const trips = days(fewest);
  fewest.notes.unshift(
    trips < fastest.visits.length
      ? `${fewest.visits.length} ${plural(fewest.visits.length, 'визит', 'визита', 'визитов')} за ${trips} ${plural(trips, 'день', 'дня', 'дней')}: приёмы сгруппированы, между ними не меньше ${GAP_MIN} минут.`
      : 'Все визиты в разные дни: так требуют сроки или порядок назначений.',
  );
  if (sameVisits(fewest.visits, fastest.visits) && trips === days(fastest)) fewest.notes.push('Самый быстрый вариант уже с наименьшим числом поездок.');
  fastest.notes.unshift('Каждый шаг поставлен на ближайшее свободное время.');

  const results: VariantResult[] = [fastest, fewest];
  if (input.prefer) results.push(planVariant(input, 'convenient'));
  const variants: CareScheduleVariant[] = [];
  for (const r of results) {
    for (const u of r.unplaced) if (!fastest.unplaced.some((x) => x.stepId === u.stepId)) r.notes.push(`Шаг «${input.steps.find((s) => s.id === u.stepId)?.title ?? ''}» в этом варианте поставить не удалось.`);
    const v = summarize(r);
    if (v) variants.push(v);
  }
  return { variants, unplaced: fastest.unplaced };
}

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
