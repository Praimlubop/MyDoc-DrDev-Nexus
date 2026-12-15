/**
 * Nexus Smart Schedule: GET /v1/patient/care-schedule — предложение порядка и времени записей по шагам, подтверждённым врачом.
 *
 * Только чтение: ничего не пишем в MyDoc, записывается сам пациент. Свободные окна берём теми же вызовами и тем же кэшем,
 * что и публичные /clinics/:branchId/{doctors,slots}. Сам подбор — чистые функции в `care/schedule.ts`.
 * Обращений к MyDoc за вызов не больше SCHEDULE_BUDGET (фактических, без кэша); по истечении времени отдаём partial-план,
 * остальное добирают следующие запросы клиента (кэш клиента MyDoc). Одинаковые одновременные запросы делят один расчёт.
 */
import { Hono } from 'hono';
import type { CareScheduleSkipped, CareSchedulePlan, CareStep, ISODate } from '../../../contracts/api.ts';
import { ownPatientRecords } from '../core/access.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import { badRequest, envelope, notFound } from '../core/http.ts';
import { sessionOf, type AuthVars, type Sessions } from '../core/session.ts';
import type { PatientRecord } from '../core/identity.ts';
import type { Store } from '../core/store.ts';
import type { Tenant, TenantRegistry } from '../core/tenants.ts';
import { MyDocError } from '../mydoc/client.ts';
import { activeDemoProtocolId, isDemoProtocolId } from '../care/demo-case.ts';
import { linkSteps } from '../care/dependencies.ts';
import { addDays, buildSchedule, maxDay, orderSteps, type Offer, type Prefer, type ScheduleStep } from '../care/schedule.ts';
import { dayTsToISO, mapBookingService, todayAlmaty, type RawAvailability, type RawBookingService, type RawBookingStaff } from '../mydoc/mappers.ts';
import { CARE_STEPS, patientStep, resolveSteps, type StoredStep } from './care.ts';
import { LOCAL_PROTOCOLS, patientJournal, type LocalProtocol } from './protocols.ts';

export const SCHEDULE_HORIZON_DAYS = 21;
export const SCHEDULE_BUDGET = 40;
const MAX_STEPS = 8;
const MAX_DOCTORS = 3;
const MAX_DATES = 7;
const DISCLAIMER = 'Nexus предлагает время, записываетесь вы. Порядок и сроки — из назначений врача, их мы не меняем.';
const PREFERS: readonly string[] = ['morning', 'afternoon', 'evening'];

interface Deps {
  registry: TenantRegistry;
  sessions: Sessions;
  store: Store;
  now?: () => number;
}

export function scheduleRoutes(deps: Deps) {
  const r = new Hono<AuthVars>();
  const { registry, sessions, store } = deps;
  const now = deps.now ?? Date.now;
  /** Идущие расчёты (single-flight) по ключу клиника+пациент+филиал+prefer. */
  const flights = new Map<string, Promise<{ plan: CareSchedulePlan; net: number }>>();

  r.get('/patient/care-schedule', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    if (!Number.isInteger(branchId) || branchId <= 0) throw badRequest('Выберите филиал.');
    const preferRaw = c.req.query('prefer');
    if (preferRaw !== undefined && preferRaw !== '' && !PREFERS.includes(preferRaw)) throw badRequest('prefer: morning, afternoon или evening.');
    const prefer = preferRaw ? (preferRaw as Prefer) : undefined;

    // Филиал должен принадлежать клинике одной из карточек пациента; чужой и несуществующий — одинаковый 404.
    let tenant: Tenant | undefined;
    for (const rec of ownPatientRecords(s)) {
      const t = registry.get(rec.tenantId);
      if (t && (await new Catalog(t).hasBranch(branchId))) {
        tenant = t;
        break;
      }
    }
    if (!tenant) throw notFound('Филиал не найден.');
    const records = ownPatientRecords(s, { tenantId: tenant.config.id });

    const nowMs = now();
    const key = [tenant.config.id, records.map((x) => x.patientId).sort().join(','), branchId, prefer ?? '', s.demoCase ?? ''].join('|');
    const reply = (plan: CareSchedulePlan, net: number) => {
      c.header('Cache-Control', 'no-store');
      c.header('X-Upstream-Requests', String(net)); // фактические обращения к MyDoc (без попаданий в кэш)
      return c.json(envelope(plan, { source: 'live', tenantId: tenant!.config.id, branchId }));
    };

    // Single-flight: одинаковые одновременные запросы ждут один расчёт. Досчёт partial-плана — следующими запросами клиента:
    // найденные окна лежат в кэше клиента MyDoc, повторный запрос начинает с них. Долгого фона нет (лимит 50 обращений на вызов в Workers).
    let flight = flights.get(key);
    if (!flight) {
      const f = runPlan({ tenant, records, branchId, prefer, nowMs, demoCase: s.demoCase, store });
      flight = f.then((r) => (flights.delete(key), r), (e) => (flights.delete(key), Promise.reject(e)));
      flights.set(key, flight);
      try {
        c.executionCtx.waitUntil(flight.catch(() => undefined)); // в Workers: дать закончить обращение, начатое до дедлайна
      } catch {
        /* нет контекста выполнения (Node, тесты) */
      }
    }
    const { plan, net } = await flight;
    return reply(plan, net);
  });

  return r;
}

/** Настройка времени ответа: через budgetMs расчёт перестаёт брать новые обращения и отдаёт найденное (partial). Меняют тесты. */
export const scheduleTuning = { budgetMs: 4500 };
/** До скольких дней с окнами у одного врача добираем (ближайшее окно — первым запросом) и сколько ещё дат спрашиваем. */
const TARGET_DAYS = 4;
const EXTRA_DATES = 3;

interface RunInput {
  tenant: Tenant;
  records: PatientRecord[];
  branchId: number;
  prefer: Prefer | undefined;
  nowMs: number;
  demoCase: string | undefined;
  store: Store;
}

/**
 * Расчёт плана. Обращения к MyDoc идут по одному (клиент держит интервал между запросами — лимит MyDoc, обходить нельзя).
 * Лишнее убрано: один bookingservices на филиал, один bookingstaff на услугу, окна — теми же URL, что у публичных
 * маршрутов (общий кэш клиента). Даты добираем по убыванию «общности» (дни, где окна есть у нескольких шагов, нужны
 * варианту «меньше поездок») и только пока у врача меньше TARGET_DAYS дней с окнами.
 * `net` — число фактических обращений (без попаданий в кэш).
 */
async function runPlan(inp: RunInput): Promise<{ plan: CareSchedulePlan; net: number }> {
  const { tenant, records, branchId, prefer, nowMs, store } = inp;
  const stats = tenant.client.stats;
  const startedAt = Date.now();
  const today = todayAlmaty(nowMs);
  const horizonEnd = addDays(today, SCHEDULE_HORIZON_DAYS);
  let net = 0;
  let budgetHit = false;
  let timedOut = false;
  let done = 0;
  let total = 0;
  /** Одно обращение: не начинаем новое после дедлайна и сверх бюджета; считаем только то, что реально ушло в сеть. */
  const guarded = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    if (net >= SCHEDULE_BUDGET) return (budgetHit = true), null;
    if (Date.now() - startedAt > scheduleTuning.budgetMs) return (timedOut = true), null;
    const before = stats.requests;
    try {
      return await fn();
    } finally {
      net += stats.requests - before;
      done++;
    }
  };

  /* 1. Шаги пациента: те же, что в /patient/care-steps, статус — по живому журналу. */
  const all: CareStep[] = [];
  const bookedDay = new Map<string, ISODate>();
  for (const rec of records) {
    const steps = store
      .values<StoredStep>(CARE_STEPS)
      .filter((x) => x.tenantId === rec.tenantId && x.patientId === rec.patientId && x.status === 'confirmed' && x.branchId === branchId);
    const demo = activeDemoProtocolId(store.values<LocalProtocol>(LOCAL_PROTOCOLS).filter((p) => p.tenantId === rec.tenantId && p.patientId === rec.patientId), steps, inp.demoCase);
    for (let i = steps.length - 1; i >= 0; i--) if (isDemoProtocolId(steps[i].protocolId) && steps[i].protocolId !== demo) steps.splice(i, 1);
    if (steps.length === 0) continue;
    const before = stats.requests;
    const journal = await patientJournal(tenant, rec.patientId);
    net += stats.requests - before;
    const closed = store
      .values<StoredStep>(CARE_STEPS)
      .filter((x) => x.tenantId === rec.tenantId && x.patientId === rec.patientId && x.status !== 'confirmed' && x.appointmentId);
    const resolved = resolveSteps([...steps, ...closed], journal, nowMs);
    for (const st of steps) {
      const { live, row } = resolved.get(st.id)!;
      all.push({ ...patientStep(st), ...live });
      if (live.status === 'booked' && row) bookedDay.set(st.id, dayTsToISO(row.day));
    }
  }
  const linked = linkSteps(all);
  const open = linked.filter((x) => (x.status === 'confirmed' || x.status === 'overdue') && !x.appointmentId);

  /* 2. Что не планируем вообще. */
  const skipped: CareScheduleSkipped[] = [];
  const blocked = new Map<string, string>();
  const block = (st: CareStep, reason: CareScheduleSkipped['reason'], text: string) => {
    skipped.push({ stepId: st.id, title: st.title, reason, text });
    blocked.set(st.id, st.title);
  };
  const services = new Map<number, { name: string; durationMin: number; online: boolean }>();
  if (open.length) {
    total++;
    const res = await guarded(() => tenant.client.get<{ services: RawBookingService[] }>('bookingservices', { branch_id: branchId }, TTL.booking));
    for (const raw of res?.Data?.services ?? []) {
      const svc = mapBookingService(raw);
      if (svc.branchId === branchId) services.set(svc.id, { name: svc.name, durationMin: svc.durationMin, online: svc.online });
    }
  }
  const servicesKnown = open.length === 0 || services.size > 0;
  const candidates: CareStep[] = [];
  for (const st of open) {
    if (st.condition) {
      if (st.conditionKind !== 'everyday')
        block(st, 'clinical_condition', 'У шага есть медицинское условие — наступило ли оно, решает врач. Время подбирать рано.');
      else block(st, 'everyday_condition', 'Запланируете, когда условие наступит: шаг назначен с условием, автоматически время не подбираем.');
    } else if (!st.match) block(st, 'no_service', st.noMatchReason ?? 'Для шага не подобрана услуга филиала.');
    else if (!servicesKnown) continue; // список услуг не получен (дедлайн или ошибка) — ничего не утверждаем про услугу
    else if (!services.get(st.match.serviceId)?.online) block(st, 'no_service', 'Услуги нет в онлайн-записи этого филиала — запишитесь через администратора.');
    else candidates.push(st);
  }
  // Не больше MAX_STEPS: просроченные и ближайшие по сроку раньше.
  candidates.sort((a, b) => (a.status === 'overdue' ? 0 : 1) - (b.status === 'overdue' ? 0 : 1) || (a.dueTo ?? '9999').localeCompare(b.dueTo ?? '9999') || a.id.localeCompare(b.id));
  for (const st of candidates.splice(MAX_STEPS)) block(st, 'limit', `В один план входит до ${MAX_STEPS} шагов — этот запишите отдельно.`);

  const planSteps: ScheduleStep[] = candidates.map((st) => ({
    id: st.id,
    title: st.title,
    serviceId: st.match!.serviceId,
    serviceName: services.get(st.match!.serviceId)?.name ?? st.match!.serviceName,
    branchId,
    dueFrom: st.dueFrom,
    dueTo: st.dueTo,
    overdue: st.status === 'overdue' || (!!st.dueTo && st.dueTo < today),
    after: st.after?.stepIds ?? [],
    afterBookedDay: (st.after?.stepIds ?? []).map((id) => bookedDay.get(id) ?? '').filter(Boolean).sort().pop() ?? null,
  }));

  /* 3. Свободные окна. */
  const offers = new Map<string, Offer[]>(planSteps.map((p) => [p.id, []]));
  const failed = new Set<string>();
  const noWindow: CareScheduleSkipped[] = [];
  const lowOf = new Map<string, ISODate>();
  const highOf = new Map<string, ISODate>();
  const ordered = orderSteps(planSteps);
  for (const p of ordered) {
    // Нижняя граница — не раньше предшественников, чтобы не тратить обращения на даты, которые всё равно не подойдут.
    let lo = maxDay(today, p.dueFrom ?? today);
    for (const a of p.after) if (lowOf.has(a)) lo = maxDay(lo, addDays(lowOf.get(a)!, 1));
    lowOf.set(p.id, lo);
    highOf.set(p.id, p.dueTo && p.dueTo >= today && p.dueTo < horizonEnd ? p.dueTo : horizonEnd);
  }
  const doctorsOf = new Map<number, Array<{ id: number; name: string; durationMin: number | null }>>();
  interface Job { step: ScheduleStep; doctor: { id: number; name: string }; durationMin: number; avail: ISODate[]; pending: ISODate[] }
  const slotJobs: Job[] = [];
  const askAvailability = async (p: ScheduleStep, doctorId: number, date?: ISODate): Promise<RawAvailability | null> => {
    try {
      const res = await guarded(() =>
        tenant.client.get<RawAvailability>('bookingavailability', { branch_id: branchId, service_ids: String(p.serviceId), staff_id: doctorId, datetime: date }, TTL.slots),
      );
      return res?.Data ?? null;
    } catch (e) {
      if (e instanceof MyDocError) return (failed.add(p.id), null);
      throw e;
    }
  };
  /** Перепроверяем ответ по полям: дата в пределах срока, врач тот, что спрашивали. */
  const absorb = (p: ScheduleStep, doctor: { id: number; name: string }, durationMin: number, raw: RawAvailability | null) => {
    if (!raw || !raw.date || (raw.master_id && raw.master_id !== doctor.id)) return;
    if (raw.date < lowOf.get(p.id)! || raw.date > highOf.get(p.id)!) return;
    const windows = (raw.slots ?? []).map((w) => ({ from: Math.ceil(w.from / 60), to: Math.floor(w.to / 60) })).filter((w) => w.to > w.from);
    if (!windows.length) return;
    const dur = Math.max(durationMin, Math.round((raw.min_duration ?? 0) / 60), 5);
    const list = offers.get(p.id)!;
    if (!list.some((o) => o.day === raw.date && o.doctorId === doctor.id)) list.push({ day: raw.date, doctorId: doctor.id, doctorName: doctor.name, durationMin: dur, windows });
  };

  const live: ScheduleStep[] = [];
  for (const p of ordered) {
    if (lowOf.get(p.id)! > highOf.get(p.id)!) {
      noWindow.push({ stepId: p.id, title: p.title, reason: 'no_slots', text: p.dueFrom && p.dueFrom > horizonEnd ? `Срок начнётся позже, чем через ${SCHEDULE_HORIZON_DAYS} дней — подберём время ближе к нему.` : 'Окно срока врача не попадает в ближайшие недели.' });
    } else live.push(p);
  }
  total += new Set(live.map((p) => p.serviceId)).size;
  for (const p of live) {
    if (doctorsOf.has(p.serviceId)) continue;
    let list: Array<{ id: number; name: string; durationMin: number | null }> = [];
    try {
      const res = await guarded(() => tenant.client.get<RawBookingStaff[]>('bookingstaff', { branch_id: branchId, service_ids: String(p.serviceId) }, TTL.booking));
      if (res) list = (res.Data ?? []).filter((d) => Number.isInteger(d.id) && d.id > 0).slice(0, MAX_DOCTORS).map((d) => ({ id: d.id, name: d.fullname.trim(), durationMin: d.duration != null ? Math.round(d.duration / 60) : null }));
      if (res) doctorsOf.set(p.serviceId, list);
    } catch (e) {
      if (!(e instanceof MyDocError)) throw e;
      failed.add(p.id);
    }
  }
  for (const p of live) total += doctorsOf.get(p.serviceId)?.length ?? 0;
  // Ближайшее окно каждого врача — одним запросом (без даты или с нижней границей).
  for (const p of live) {
    const lo = lowOf.get(p.id)!;
    for (const d of doctorsOf.get(p.serviceId) ?? []) {
      const durationMin = Math.max(services.get(p.serviceId)?.durationMin ?? 0, d.durationMin ?? 0);
      const raw = await askAvailability(p, d.id, lo > today ? lo : undefined);
      absorb(p, d, durationMin, raw);
      slotJobs.push({ step: p, doctor: d, durationMin, avail: raw?.available_dates ?? [], pending: [] });
    }
  }
  // Какие даты нужны нескольким шагам сразу — их берём первыми.
  const stepsOnDate = new Map<ISODate, Set<string>>();
  for (const j of slotJobs) for (const x of j.avail) if (x >= lowOf.get(j.step.id)! && x <= highOf.get(j.step.id)!) (stepsOnDate.get(x) ?? stepsOnDate.set(x, new Set()).get(x)!).add(j.step.id);
  for (const j of slotJobs) {
    const have = (offers.get(j.step.id) ?? []).filter((o) => o.doctorId === j.doctor.id).map((o) => o.day);
    j.pending = j.avail
      .filter((x) => x >= lowOf.get(j.step.id)! && x <= highOf.get(j.step.id)! && !have.includes(x))
      .sort((a, b) => (stepsOnDate.get(b)?.size ?? 0) - (stepsOnDate.get(a)?.size ?? 0) || a.localeCompare(b))
      .slice(0, EXTRA_DATES);
    total += j.pending.length;
  }
  const daysOf = (stepId: string) => new Set((offers.get(stepId) ?? []).map((o) => o.day)).size;
  for (let round = 0; round < EXTRA_DATES && !budgetHit && !timedOut; round++) {
    for (const job of slotJobs) {
      const date = job.pending[round];
      if (!date) continue;
      if (daysOf(job.step.id) >= TARGET_DAYS) {
        total--; // ранний выход: дней с окнами уже достаточно
        continue;
      }
      if (budgetHit || timedOut) break;
      absorb(job.step, job.doctor, job.durationMin, await askAvailability(job.step, job.doctor.id, date));
    }
  }

  /* 4. Подбор. */
  const partial = budgetHit || timedOut;
  const withWindows = planSteps.filter((p) => !noWindow.some((n) => n.stepId === p.id));
  const { variants, unplaced } = buildSchedule({ steps: withWindows, offers, blocked, nowMs, prefer });
  for (const u of unplaced) {
    const title = planSteps.find((p) => p.id === u.stepId)?.title ?? '';
    const empty = (offers.get(u.stepId) ?? []).length === 0;
    const cut = u.reason === 'no_slots' && empty && (partial || failed.has(u.stepId));
    // В неполном плане «нет окон» не утверждаем: шаг мог просто не успеть проверяться.
    if (partial && u.reason === 'no_slots' && empty) continue;
    skipped.push({
      stepId: u.stepId,
      title,
      reason: cut ? 'budget' : u.reason,
      text: cut ? 'Не успели проверить все окна врачей — откройте запись по шагу и выберите время там.' : u.text,
    });
  }
  skipped.push(...noWindow);
  if (partial) {
    const note = 'План уточняется: окна проверены не у всех врачей и не на все даты. Обновите через несколько секунд — найденное уже сохранено.';
    for (const v of variants) v.notes.push(note);
  }
  const plan: CareSchedulePlan = {
    variants,
    skipped,
    horizonDays: SCHEDULE_HORIZON_DAYS,
    generatedAt: new Date(nowMs).toISOString(),
    disclaimer: DISCLAIMER,
    ...(partial ? { partial: true, progress: { done: Math.min(done, Math.max(total, done)), total: Math.max(total, done) } } : {}),
  };
  return { plan, net };
}
