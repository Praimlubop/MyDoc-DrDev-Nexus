/**
 * Nexus Smart Schedule: GET /v1/patient/care-schedule — предложение порядка и времени записей по шагам, подтверждённым врачом.
 *
 * Только чтение: ничего не пишем в MyDoc, записывается сам пациент. Свободные окна берём теми же вызовами и тем же кэшем,
 * что и публичные /clinics/:branchId/{doctors,slots}. Сам подбор — чистые функции в `care/schedule.ts`.
 * Запросов к MyDoc за один вызов не больше SCHEDULE_BUDGET (пациенту нужен ответ, а токену — интервал между запросами).
 */
import { Hono } from 'hono';
import type { CareScheduleSkipped, CareSchedulePlan, CareStep, ISODate } from '../../../contracts/api.ts';
import { ownPatientRecords } from '../core/access.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import { badRequest, envelope, notFound } from '../core/http.ts';
import { sessionOf, type AuthVars, type Sessions } from '../core/session.ts';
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
    const today = todayAlmaty(nowMs);
    const horizonEnd = addDays(today, SCHEDULE_HORIZON_DAYS);
    let spent = 0;
    let budgetHit = false;
    /** Обращение к MyDoc (с учётом кэша — это верхняя оценка). */
    const spend = () => {
      if (spent >= SCHEDULE_BUDGET) return (budgetHit = true), false;
      spent++;
      return true;
    };

    /* 1. Шаги пациента: те же, что в /patient/care-steps, статус — по живому журналу. */
    const all: CareStep[] = [];
    const bookedDay = new Map<string, ISODate>();
    for (const rec of records) {
      const steps = store
        .values<StoredStep>(CARE_STEPS)
        .filter((x) => x.tenantId === rec.tenantId && x.patientId === rec.patientId && x.status === 'confirmed' && x.branchId === branchId);
      const demo = activeDemoProtocolId(store.values<LocalProtocol>(LOCAL_PROTOCOLS).filter((p) => p.tenantId === rec.tenantId && p.patientId === rec.patientId), steps, s.demoCase);
      for (let i = steps.length - 1; i >= 0; i--) if (isDemoProtocolId(steps[i].protocolId) && steps[i].protocolId !== demo) steps.splice(i, 1);
      if (steps.length === 0) continue;
      spend();
      const journal = await patientJournal(tenant, rec.patientId);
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
    if (open.length && spend()) {
      const res = await tenant.client.get<{ services: RawBookingService[] }>('bookingservices', { branch_id: branchId }, TTL.booking);
      for (const raw of res.Data?.services ?? []) {
        const svc = mapBookingService(raw);
        if (svc.branchId === branchId) services.set(svc.id, { name: svc.name, durationMin: svc.durationMin, online: svc.online });
      }
    }
    const candidates: CareStep[] = [];
    for (const st of open) {
      if (st.condition) {
        if (st.conditionKind !== 'everyday')
          block(st, 'clinical_condition', 'У шага есть медицинское условие — наступило ли оно, решает врач. Время подбирать рано.');
        else block(st, 'everyday_condition', 'Запланируете, когда условие наступит: шаг назначен с условием, автоматически время не подбираем.');
      } else if (!st.match) block(st, 'no_service', st.noMatchReason ?? 'Для шага не подобрана услуга филиала.');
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

    /* 3. Свободные окна: сначала по первой дате каждого врача, потом добираем даты по кругу, пока есть бюджет. */
    const offers = new Map<string, Offer[]>(planSteps.map((p) => [p.id, []]));
    const failed = new Set<string>();
    const noWindow: CareScheduleSkipped[] = [];
    const lowOf = new Map<string, ISODate>();
    const highOf = new Map<string, ISODate>();
    for (const p of orderSteps(planSteps)) {
      // Нижняя граница — не раньше предшественников, чтобы не тратить обращения на даты, которые всё равно не подойдут.
      let lo = maxDay(today, p.dueFrom ?? today);
      for (const a of p.after) if (lowOf.has(a)) lo = maxDay(lo, addDays(lowOf.get(a)!, 1));
      lowOf.set(p.id, lo);
      highOf.set(p.id, p.dueTo && p.dueTo >= today && p.dueTo < horizonEnd ? p.dueTo : horizonEnd);
    }
    const doctorsOf = new Map<number, Array<{ id: number; name: string; durationMin: number | null }>>();
    const slotJobs: Array<{ step: ScheduleStep; doctor: { id: number; name: string }; durationMin: number; pending: ISODate[] }> = [];
    const askAvailability = async (p: ScheduleStep, doctorId: number, date?: ISODate): Promise<RawAvailability | null> => {
      if (!spend()) return null;
      try {
        return (await tenant.client.get<RawAvailability>(
          'bookingavailability',
          { branch_id: branchId, service_ids: String(p.serviceId), staff_id: doctorId, datetime: date },
          TTL.slots,
        )).Data ?? null;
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

    for (const p of orderSteps(planSteps)) {
      const lo = lowOf.get(p.id)!;
      const hi = highOf.get(p.id)!;
      if (lo > hi) {
        noWindow.push({ stepId: p.id, title: p.title, reason: 'no_slots', text: p.dueFrom && p.dueFrom > horizonEnd ? `Срок начнётся позже, чем через ${SCHEDULE_HORIZON_DAYS} дней — подберём время ближе к нему.` : 'Окно срока врача не попадает в ближайшие недели.' });
        continue;
      }
      if (!doctorsOf.has(p.serviceId)) {
        let list: Array<{ id: number; name: string; durationMin: number | null }> = [];
        if (spend()) {
          try {
            const res = await tenant.client.get<RawBookingStaff[]>('bookingstaff', { branch_id: branchId, service_ids: String(p.serviceId) }, TTL.booking);
            list = (res.Data ?? []).filter((d) => Number.isInteger(d.id) && d.id > 0).slice(0, MAX_DOCTORS).map((d) => ({ id: d.id, name: d.fullname.trim(), durationMin: d.duration != null ? Math.round(d.duration / 60) : null }));
          } catch (e) {
            if (!(e instanceof MyDocError)) throw e;
            failed.add(p.id);
          }
          doctorsOf.set(p.serviceId, list);
        }
      }
      for (const d of doctorsOf.get(p.serviceId) ?? []) {
        const durationMin = Math.max(services.get(p.serviceId)?.durationMin ?? 0, d.durationMin ?? 0);
        const raw = await askAvailability(p, d.id, lo > today ? lo : undefined);
        absorb(p, d, durationMin, raw);
        const have = (offers.get(p.id) ?? []).filter((o) => o.doctorId === d.id).map((o) => o.day);
        const pending = (raw?.available_dates ?? []).filter((x) => x >= lo && x <= hi && !have.includes(x)).sort().slice(0, MAX_DATES - have.length);
        slotJobs.push({ step: p, doctor: d, durationMin, pending });
      }
    }
    for (let round = 0; round < MAX_DATES - 1 && !budgetHit; round++) {
      for (const job of slotJobs) {
        const date = job.pending[round];
        if (!date) continue;
        if (budgetHit) break;
        absorb(job.step, job.doctor, job.durationMin, await askAvailability(job.step, job.doctor.id, date));
      }
    }

    /* 4. Подбор. */
    const withWindows = planSteps.filter((p) => !noWindow.some((n) => n.stepId === p.id));
    const { variants, unplaced } = buildSchedule({ steps: withWindows, offers, blocked, nowMs, prefer });
    for (const u of unplaced) {
      const title = planSteps.find((p) => p.id === u.stepId)?.title ?? '';
      const empty = (offers.get(u.stepId) ?? []).length === 0;
      const cut = u.reason === 'no_slots' && empty && (budgetHit || failed.has(u.stepId));
      skipped.push({
        stepId: u.stepId,
        title,
        reason: cut ? 'budget' : u.reason,
        text: cut ? 'Не успели проверить все окна врачей — откройте запись по шагу и выберите время там.' : u.text,
      });
    }
    skipped.push(...noWindow);
    const notes = budgetHit ? ['Окна проверены не у всех врачей и не на все даты: за один запрос мы смотрим ограниченное число дат. Другое время можно выбрать при записи.'] : [];
    if (notes.length) for (const v of variants) v.notes.push(...notes);

    const plan: CareSchedulePlan = {
      variants,
      skipped,
      horizonDays: SCHEDULE_HORIZON_DAYS,
      generatedAt: new Date(nowMs).toISOString(),
      disclaimer: DISCLAIMER,
    };
    return c.json(envelope(plan, { source: 'live', tenantId: tenant.config.id, branchId }));
  });

  return r;
}
