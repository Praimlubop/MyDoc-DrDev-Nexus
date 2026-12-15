/**
 * Nexus Clinic Intelligence: GET /v1/manager/clinic-intelligence — дашборд руководителя клиники.
 *
 * Отдельная роль `manager` с изолированными правами (решение пользователя 14.12): не выдаётся врачам и пациентам автоматически,
 * входит только учётной записью из секрета MANAGER_ACCOUNTS (тестовый стенд). В API MyDoc ролей и входа нет, поэтому это
 * защищённый демонстрационный контур шлюза (source: local), а данные — чтение MyDoc: журнал, график, прайс.
 *
 * В ответе только агрегаты. Карточки пациентов, протоколы, запись и платежи этой роли недоступны (404).
 * Клиника берётся из сессии; филиал из запроса сужает выбор внутри неё.
 */
import { Hono } from 'hono';
import type { ClinicIntelPeriod, ClinicIntelligence } from '../../../contracts/api.ts';
import { PERIOD_DAYS, aggregateSteps, horizonDays, periodWindow, scheduleLoad, type WorkRow } from '../analytics/clinic-intelligence.ts';
import { buildSyntheticClinic, isSyntheticBranch } from '../analytics/synthetic-clinic.ts';
import { assertManagerAccess } from '../core/access.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import { badRequest, envelope, notFound } from '../core/http.ts';
import { sessionOf, type AuthVars, type Sessions } from '../core/session.ts';
import type { Store } from '../core/store.ts';
import type { Tenant, TenantRegistry } from '../core/tenants.ts';
import { MyDocError } from '../mydoc/client.ts';
import { mapBookingService, type RawBookingService, type RawJournal } from '../mydoc/mappers.ts';
import { CARE_STEPS, type StoredStep } from './care.ts';
import { isDemoProtocolId } from '../care/demo-case.ts';
import { patientJournal } from './protocols.ts';

interface Deps {
  registry: TenantRegistry;
  sessions: Sessions;
  store: Store;
  now?: () => number;
  /** MANAGER_REAL_DATA=1: расчёт по MyDoc и шагам шлюза. По умолчанию выключено — только синтетический сценарий (решение 15.12). */
  realData?: boolean;
}

/** Результат живёт 2 минуты: переключение периода и филиала не должно каждый раз обходить MyDoc. */
const CACHE_MS = 2 * 60_000;
const SCHEDULE_CACHE_MS = 5 * 60_000;
const WORKTIME_PAGES = 3;
const JOURNAL_PAGES = 3;
/** Очередь MyDoc общая с пациентами и врачами: журналы читаются не больше чем у 12 пациентов и не дольше 6 с за расчёт. */
const MAX_PATIENTS = 12;
const JOURNAL_BUDGET_MS = 6000;

export function managerRoutes(deps: Deps) {
  const r = new Hono<AuthVars>();
  const { registry, sessions, store } = deps;
  const now = deps.now ?? Date.now;
  const realData = deps.realData === true;
  const cache = new Map<string, { at: number; data: ClinicIntelligence }>();
  const flights = new Map<string, Promise<ClinicIntelligence>>();
  const scheduleCache = new Map<string, { at: number; rows: RawJournal[]; worktime: WorkRow[] | null; failed: boolean; truncated: boolean }>();

  const loadSchedule = async (tenant: Tenant) => {
    const key = tenant.config.id;
    const hit = scheduleCache.get(key);
    if (hit && now() - hit.at < SCHEDULE_CACHE_MS) return hit;
    const days = horizonDays(now());
    let failed = false;
    let truncated = false;
    const rows: RawJournal[] = [];
    try {
      for (const day of days) {
        const got = await tenant.client.getAllCursor<RawJournal>('journal', { day, limit: 100 }, JOURNAL_PAGES, TTL.booking);
        if (got.length >= JOURNAL_PAGES * 100) truncated = true;
        rows.push(...got.filter((x) => x.day === day));
      }
    } catch (e) {
      if (!(e instanceof MyDocError)) throw e;
      failed = true;
    }
    let worktime: WorkRow[] | null = null;
    if (!failed) {
      try {
        const all: WorkRow[] = [];
        for (let page = 1; page <= WORKTIME_PAGES; page++) {
          const res = await tenant.client.get<WorkRow[]>('worktime', { page, limit: 500 }, TTL.reference);
          all.push(...(res.Data ?? []));
          if (page >= (res.Pagination?.TotalPages ?? 1)) break;
        }
        worktime = all.filter((x) => days.includes(x.day));
      } catch (e) {
        if (!(e instanceof MyDocError)) throw e;
      }
    }
    const entry = { at: now(), rows, worktime, failed, truncated };
    scheduleCache.set(key, entry);
    return entry;
  };

  const build = async (tenant: Tenant, branchId: number | null, period: ClinicIntelPeriod): Promise<ClinicIntelligence> => {
    const window = periodWindow(period, now());
    const branchList = (await new Catalog(tenant).branches()).map((b) => ({ branchId: b.id, name: (b.short_name || b.name).trim() }));
    const scope = branchId === null ? branchList : branchList.filter((b) => b.branchId === branchId);

    let steps = store.values<StoredStep>(CARE_STEPS)
      // Синтетический случай Nexus (демо-протокол) в показатели клиники не входит: реальные агрегаты не смешиваем с синтетикой.
      .filter((x) => x.tenantId === tenant.config.id && !isDemoProtocolId(x.protocolId));
    const journalByPatient = new Map<number, RawJournal[]>();
    const scoped = steps.filter((x) => branchId === null || x.branchId === branchId);
    // Сначала пациенты с самыми свежими шагами.
    const tracked = scoped.filter((x) => x.status === 'confirmed' || x.appointmentId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const patients = [...new Set(tracked.map((x) => x.patientId))];
    const started = now();
    let patientsTruncated = false;
    for (const pid of patients) {
      if (journalByPatient.size >= MAX_PATIENTS || now() - started > JOURNAL_BUDGET_MS) { patientsTruncated = true; break; }
      journalByPatient.set(pid, await patientJournal(tenant, pid));
    }
    // Шаги пациентов, чей журнал не прочитан, не считаем: иначе они выглядели бы как «не записались».
    if (patientsTruncated) {
      const read = new Set(journalByPatient.keys());
      steps = steps.filter((x) => !(x.status === 'confirmed' || x.appointmentId) || read.has(x.patientId));
    }
    const prices = new Map<string, number>();
    const priceBranches = new Set(scoped.filter((x) => x.status === 'confirmed' && x.match).map((x) => x.branchId));
    for (const b of priceBranches) {
      const res = await tenant.client.get<{ services: RawBookingService[] }>('bookingservices', { branch_id: b }, TTL.booking);
      for (const s of res.Data?.services ?? []) {
        const m = mapBookingService(s);
        if (m.branchId === b) prices.set(`${b}:${m.id}`, m.price);
      }
    }
    const agg = aggregateSteps({ steps, journalByPatient, prices, branchId, window, nowMs: now() });

    const limits: string[] = [];
    if (patientsTruncated) limits.push('patients_truncated');
    const sched = await loadSchedule(tenant);
    // Шаги и протоколы созданы в приложении (в том числе экспертами): не эквивалентны исходным данным МИС (решение 15.12).
    limits.push('app_steps_not_mis');
    if (sched.failed) limits.push('schedule_unavailable');
    else {
      if (sched.worktime === null) limits.push('worktime_unavailable');
      if (sched.truncated) limits.push('journal_truncated');
    }
    const schedule = sched.failed ? [] : scheduleLoad({ branches: scope, journal: sched.rows, worktime: sched.worktime, days: horizonDays(now()) });

    return {
      contour: { testStand: true, mode: 'real' as const },
      clinic: { tenantId: tenant.config.id, name: tenant.config.name },
      branches: branchList,
      branchId,
      period: { key: period, from: window.from, to: window.to },
      generatedAt: new Date(now()).toISOString(),
      ...agg,
      schedule,
      limits,
      origin: { funnel: 'app' as const, lostVisits: 'app' as const, openSteps: 'app' as const, returning: 'app' as const, potential: 'app' as const, schedule: 'mydoc' as const },
    };
  };

  r.get('/manager/clinic-intelligence', sessions.require('manager'), async (c) => {
    const { tenant } = assertManagerAccess(sessionOf(c), registry);
    const periodRaw = c.req.query('period') ?? '7d';
    if (!(periodRaw in PERIOD_DAYS)) throw badRequest('Период: 7d или 30d.');
    const period = periodRaw as ClinicIntelPeriod;
    const branchRaw = c.req.query('branchId');
    let branchId: number | null = null;
    if (branchRaw !== undefined && branchRaw !== '') {
      branchId = Number(branchRaw);
      // Чужой и несуществующий филиал — одинаковый 404.
      const known = Number.isInteger(branchId) && (realData ? await new Catalog(tenant).hasBranch(branchId) : isSyntheticBranch(branchId));
      if (!known) throw notFound('Филиал не найден.');
    }
    if (!realData) {
      // Синтетический сценарий: MyDoc и хранилище шлюза не читаются.
      const data = buildSyntheticClinic({ period, branchId, nowMs: now(), tenantId: tenant.config.id });
      return c.json(envelope(data, { source: 'mock', tenantId: tenant.config.id, ...(branchId !== null ? { branchId } : {}) }));
    }
    const key = `${tenant.config.id}:${branchId ?? 'all'}:${period}`;
    const hit = cache.get(key);
    let data: ClinicIntelligence;
    if (hit && now() - hit.at < CACHE_MS) data = hit.data;
    else {
      // Одинаковые одновременные запросы делят один расчёт: очередь запросов к MyDoc общая.
      let flight = flights.get(key);
      if (!flight) {
        flight = build(tenant, branchId, period).finally(() => flights.delete(key));
        flights.set(key, flight);
      }
      data = await flight;
      cache.set(key, { at: now(), data });
    }
    return c.json(envelope(data, { source: 'local', tenantId: tenant.config.id, ...(branchId !== null ? { branchId } : {}) }));
  });

  return r;
}
