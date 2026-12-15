/**
 * Nexus Clinic Intelligence: расчёт агрегатов для руководителя клиники. Чистые функции, без обращений к MyDoc.
 *
 * Правила (решения пользователя 14.12):
 *  - выход — только числа: ни ФИО, ни телефонов, ни ИИН, ни номеров пациентов, записей и шагов;
 *  - один шаг — одна запись: запись журнала закрывает не больше одного шага (`resolveSteps`), отменённая запись открывает
 *    заново не больше одного шага, а потенциал считается один раз на шаг;
 *  - потенциальная стоимость — оценка по прайсу для незакрытых шагов (`economics.ts`), не выручка и не доказанный эффект;
 *  - коммерческие показатели не влияют на подбор назначений: модуль ничего не пишет в шаги и не вызывается из подбора.
 */
import type { ClinicIntelMetric, ClinicIntelligence, ISODate } from '../../../contracts/api.ts';
import { ALMATY_OFFSET_SEC, todayAlmaty, type RawJournal } from '../mydoc/mappers.ts';
import { resolveSteps, type StoredStep } from '../routes/care.ts';
import { careEconomics, type EconomicStep } from './economics.ts';

export const PERIOD_DAYS = { '7d': 7, '30d': 30 } as const;
const DAY_MS = 86400_000;

export interface PeriodWindow {
  key: '7d' | '30d';
  from: ISODate;
  to: ISODate;
  /** Начало первого дня по Алматы (мс). */
  fromMs: number;
  /** Конец последнего дня (мс, не включительно). */
  toMs: number;
}

export function periodWindow(key: '7d' | '30d', nowMs: number): PeriodWindow {
  const to = todayAlmaty(nowMs);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (PERIOD_DAYS[key] - 1) * DAY_MS).toISOString().slice(0, 10);
  const dayStart = (iso: string) => Date.parse(`${iso}T00:00:00Z`) - ALMATY_OFFSET_SEC * 1000;
  return { key, from, to, fromMs: dayStart(from), toMs: dayStart(to) + DAY_MS };
}

export interface StepAggregates {
  funnel: ClinicIntelligence['funnel'];
  lostVisits: ClinicIntelligence['lostVisits'];
  openSteps: ClinicIntelligence['openSteps'];
  returning: ClinicIntelligence['returning'];
  potential: ClinicIntelligence['potential'];
}

const local = (value: number, scope: ClinicIntelMetric['scope']): ClinicIntelMetric => ({ value, source: 'local', scope });
const live = (value: number, scope: ClinicIntelMetric['scope']): ClinicIntelMetric => ({ value, source: 'live', scope });

/** Запись, по которой шаг был потерян: отмена или неявка. Те же условия, что у Nexus Radar (`lostVisit`), но без требования «шаг ещё открыт». */
function lostRowFor(step: StoredStep, journal: RawJournal[], nowMs: number, used: ReadonlySet<number>): RawJournal | undefined {
  const serviceId = step.match?.serviceId;
  if (!serviceId) return undefined;
  const from = step.protocolAt ? Date.parse(step.protocolAt) : Date.parse(`${step.protocolDate}T00:00:00Z`) - ALMATY_OFFSET_SEC * 1000;
  return journal
    .filter(
      (r) =>
        r.patient_id === step.patientId &&
        r.branch_id === step.branchId &&
        r.id !== step.sourceAppointmentId &&
        !used.has(r.id) &&
        (r.day + r.timefrom) * 1000 >= from &&
        (r.details ?? []).some((d) => d.service_id === serviceId) &&
        (r.rec_status === 0 || (r.status === 3 && (r.day + Math.max(r.timeto, r.timefrom)) * 1000 <= nowMs)),
    )
    .sort((a, b) => b.day + b.timefrom - (a.day + a.timefrom))[0];
}

export interface StepInput {
  /** Все шаги клиники (любые статусы); фильтр по филиалу — ниже. */
  steps: StoredStep[];
  /** Журнал MyDoc по пациентам; уже перепроверен по `patient_id`. */
  journalByPatient: Map<number, RawJournal[]>;
  /** Цена услуги по прайсу филиала: ключ `branchId:serviceId`. */
  prices: Map<string, number>;
  branchId: number | null;
  window: PeriodWindow;
  nowMs: number;
}

export function aggregateSteps(input: StepInput): StepAggregates {
  const { window: w, nowMs } = input;
  const today = todayAlmaty(nowMs);
  const soon = new Date(Date.parse(today) + 7 * DAY_MS).toISOString().slice(0, 10);
  const steps = input.steps.filter((s) => input.branchId === null || s.branchId === input.branchId);

  const groups = new Map<string, StoredStep[]>();
  for (const s of steps) {
    const k = `${s.patientId}:${s.branchId}`;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }

  let recommended = 0, confirmed = 0, booked = 0, attended = 0;
  let cancelled = 0, noShow = 0, recovered = 0;
  const open = { overdueOver14: 0, overdue: 0, dueSoon: 0, later: 0, conditional: 0 };
  const cohortPatients = new Set<number>();
  const returnedPatients = new Set<number>();
  const openForMoney: EconomicStep[] = [];
  const seen = new Set<string>();

  const inWindow = (ms: number) => ms >= w.fromMs && ms < w.toMs;

  for (const [, group] of groups) {
    const journal = input.journalByPatient.get(group[0].patientId) ?? [];
    // Те же правила, что у врача и пациента: запись журнала закрывает не больше одного шага.
    const active = group.filter((s) => s.status === 'confirmed' || s.appointmentId);
    const resolved = resolveSteps(active, journal, nowMs);
    const statusOf = (s: StoredStep) => resolved.get(s.id)?.live.status ?? s.status;
    const used = new Set<number>();

    for (const s of group) {
      if (seen.has(s.id)) continue; // защита от дублей в хранилище: шаг считается один раз
      seen.add(s.id);
      const isConfirmed = s.status !== 'suggested' && s.status !== 'dismissed';
      const st = statusOf(s);

      // Воронка: шаги, отправленные за период (по дате создания шага).
      if (inWindow(Date.parse(s.createdAt))) {
        recommended++;
        if (isConfirmed) {
          confirmed++;
          cohortPatients.add(s.patientId);
          if (st === 'booked' || st === 'done') booked++;
          if (st === 'done') {
            attended++;
            returnedPatients.add(s.patientId);
          }
        }
      }

      // Незакрытые шаги: только подтверждённые, которые можно отследить по журналу (услуга выбрана). Условные — отдельно.
      if (s.status === 'confirmed' && s.match?.serviceId && (st === 'confirmed' || st === 'overdue')) {
        if (s.condition) {
          open.conditional++;
        } else {
          if (st === 'overdue' && s.dueTo) {
            const days = Math.round((Date.parse(today) - Date.parse(s.dueTo)) / DAY_MS);
            if (days > 14) open.overdueOver14++;
            else open.overdue++;
          } else if (s.dueTo && s.dueTo <= soon) open.dueSoon++;
          else open.later++;
          openForMoney.push({
            id: s.id,
            patientId: s.patientId,
            serviceId: s.match.serviceId,
            decidedAt: null,
            listPrice: input.prices.get(`${s.branchId}:${s.match.serviceId}`) ?? 0,
          });
        }
        // Потерянная запись открытого шага (Radar): одна отмена — один шаг.
        const lost = resolved.get(s.id)?.lost;
        if (lost) {
          used.add(lost.rowId);
          const row = journal.find((r) => r.id === lost.rowId);
          if (row && inWindow(row.day * 1000)) {
            if (lost.kind === 'cancelled') cancelled++;
            else noShow++;
          }
        }
      }
    }

    // Восстановленные визиты: по шагу была отмена или неявка, но пациент записался заново или пришёл.
    // Строки, уже отданные открытым шагам, не используются повторно.
    const order = [...group].sort((a, b) => (a.protocolAt ?? a.protocolDate).localeCompare(b.protocolAt ?? b.protocolDate) || a.id.localeCompare(b.id));
    for (const s of order) {
      if (s.status !== 'confirmed' || !s.match?.serviceId) continue;
      const st = statusOf(s);
      if (st !== 'booked' && st !== 'done') continue;
      const row = lostRowFor(s, journal, nowMs, used);
      if (!row) continue;
      used.add(row.id);
      if (inWindow(row.day * 1000)) recovered++;
    }
  }

  // Потенциал: оценка по прайсу для открытых шагов; записей для сверки нет, значит ничего не «покрыто» — каждый шаг один раз.
  const priced = openForMoney.filter((x) => x.listPrice > 0);
  const eco = careEconomics(priced, new Map(), [], nowMs);

  return {
    funnel: { recommended: local(recommended, 'period'), confirmed: local(confirmed, 'period'), booked: live(booked, 'period'), attended: live(attended, 'period') },
    lostVisits: { cancelled: live(cancelled, 'period'), noShow: live(noShow, 'period'), recovered: live(recovered, 'period') },
    openSteps: {
      overdueOver14: live(open.overdueOver14, 'now'),
      overdue: live(open.overdue, 'now'),
      dueSoon: live(open.dueSoon, 'now'),
      later: live(open.later, 'now'),
      conditional: local(open.conditional, 'now'),
    },
    returning: { patients: local(cohortPatients.size, 'period'), returned: live(returnedPatients.size, 'period') },
    potential: { value: eco.pendingPotential, currency: 'KZT', steps: priced.length, source: 'live', scope: 'now', kind: 'estimate_not_revenue' },
  };
}

/* ───────────── Загрузка расписания ───────────── */

export interface WorkRow { branch_id: number; day: number; time_from: number; time_to: number; status_day?: number; doc_id?: number }

export interface ScheduleInput {
  branches: Array<{ branchId: number; name: string }>;
  /** Записи журнала MyDoc на ближайшие дни. */
  journal: RawJournal[];
  /** График врачей `/worktime`; null — не получен. */
  worktime: WorkRow[] | null;
  /** Сутки горизонта: начало дня по Алматы (unix, сек). */
  days: number[];
}

const round1 = (x: number) => Math.round(x * 10) / 10;

export function scheduleLoad(input: ScheduleInput): ClinicIntelligence['schedule'] {
  const days = new Set(input.days);
  const seenRows = new Set<number>();
  return input.branches.map(({ branchId, name }) => {
    const rows = input.journal.filter((r) => r.branch_id === branchId && days.has(r.day) && r.rec_status !== 0 && !seenRows.has(r.id));
    for (const r of rows) seenRows.add(r.id);
    const bookedHours = round1(rows.reduce((a, r) => a + Math.max(0, r.timeto - r.timefrom), 0) / 3600);
    const base = { branchId, name, appointments: live(rows.length, 'ahead'), bookedHours: live(bookedHours, 'ahead') };
    if (!input.worktime) return { ...base, capacityHours: null, freeHours: null, loadPct: null };
    // Ёмкость — часы приёма по графику врачей (`/worktime`, рабочие дни); свободные часы — оценка: ёмкость минус занятое.
    const capSec = input.worktime
      .filter((x) => x.branch_id === branchId && days.has(x.day) && (x.status_day ?? 1) === 1 && x.time_to > x.time_from)
      .reduce((a, x) => a + (x.time_to - x.time_from), 0);
    const capacityHours = round1(capSec / 3600);
    const freeHours = round1(Math.max(0, capacityHours - bookedHours));
    const loadPct = capacityHours > 0 ? Math.min(100, Math.round((100 * bookedHours) / capacityHours)) : 0;
    return { ...base, capacityHours: live(capacityHours, 'ahead'), freeHours: live(freeHours, 'ahead'), loadPct: live(loadPct, 'ahead') };
  });
}

/** Сутки горизонта (начало дня по Алматы, unix сек) от сегодняшнего дня. */
export function horizonDays(nowMs: number, count = 7): number[] {
  const t0 = Date.parse(`${todayAlmaty(nowMs)}T00:00:00Z`) / 1000 - ALMATY_OFFSET_SEC;
  return Array.from({ length: count }, (_, i) => t0 + i * 86400);
}
