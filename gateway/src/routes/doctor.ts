/**
 * Кабинет врача (C-09): филиалы, расписание, карточка и история пациента, статус приёма.
 *
 * Права:
 * - расписание — по должности или графику врача в филиале;
 * - карточка и история пациента — только при связи «врач — пациент» (`assertCareRelation`):
 *   у пациента есть неотменённая запись к этому врачу. Иначе 404, как будто карточки нет;
 * - история показывает записи и подписанные протоколы пациента в филиалах врача (должность или график)
 *   и всё, что относится к самому врачу. Другие филиалы клиники врачу не видны.
 *
 * Статус приёма («начат», «завершён») в API не выставить (`PATCH /appointments` принимает только
 * день, время, врача и услуги), поэтому он хранится в шлюзе: `source: 'local'`.
 */
import { Hono } from 'hono';
import type { Appointment, Clinic, ISODate, PatientProfile, Protocol } from '../../../contracts/api.ts';
import { assertCareRelation } from '../core/access.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import { GatewayError, badRequest, envelope, notFound } from '../core/http.ts';
import { dobToISO, type DoctorRecord } from '../core/identity.ts';
import { sessionOf, type AuthVars, type SessionRecord, type Sessions } from '../core/session.ts';
import type { Store } from '../core/store.ts';
import type { Tenant, TenantRegistry } from '../core/tenants.ts';
import { dayTsToISO, mapJournal, maskIin, maskPhone, todayAlmaty, type RawJournal, type RawPatient } from '../mydoc/mappers.ts';
import { LOCAL_PROTOCOLS, localProtocolKey, patientJournal, patientSignedProtocols, publicProtocol, type LocalProtocol } from './protocols.ts';

export interface DoctorDeps {
  registry: TenantRegistry;
  sessions: Sessions;
  store: Store;
  now?: () => number;
}

export type VisitState = NonNullable<Appointment['visitState']>;
export const VISITS = 'visits';
interface VisitRecord {
  state: VisitState;
  doctorId: number;
  updatedAt: string;
}

/** Допустимые переходы статуса приёма. Завершённый можно вернуть в работу, если врач ошибся. */
const NEXT: Record<VisitState, VisitState[]> = {
  not_started: ['in_progress'],
  in_progress: ['completed', 'not_started'],
  completed: ['in_progress'],
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function doctorRoutes(deps: DoctorDeps) {
  const r = new Hono<AuthVars>();
  const { registry, sessions, store } = deps;
  const now = deps.now ?? Date.now;

  const allowedBranches = (d: DoctorRecord) => new Set([...d.branchIds, ...d.scheduleBranchIds]);

  const doctorInBranch = (s: SessionRecord, branchId: number): { doctor: DoctorRecord; tenant: Tenant } => {
    if (!Number.isInteger(branchId) || branchId <= 0) throw badRequest('Выберите филиал.');
    const doctor = s.doctors.find((d) => allowedBranches(d).has(branchId));
    const tenant = doctor && registry.get(doctor.tenantId);
    if (!doctor || !tenant) throw notFound('Филиал не найден.');
    return { doctor, tenant };
  };

  const patientRow = async (tenant: Tenant, patientId: number): Promise<RawPatient | undefined> => {
    const rows = (await tenant.client.get<RawPatient[]>('patients', { id: patientId, limit: 5 }, TTL.reference)).Data ?? [];
    return rows.find((p) => p.id === patientId);
  };

  const visitOf = (tenantId: string, appointmentId: number): VisitState =>
    store.get<VisitRecord>(VISITS, `${tenantId}:${appointmentId}`)?.state ?? 'not_started';

  const withLocal = (a: Appointment): Appointment => {
    const p = store.get<LocalProtocol>(LOCAL_PROTOCOLS, localProtocolKey(a.tenantId, a.id));
    return { ...a, visitState: visitOf(a.tenantId, a.id), hasProtocol: a.hasProtocol || !!p?.final };
  };

  r.get('/doctor/branches', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const out: Clinic[] = [];
    for (const d of s.doctors) {
      const tenant = registry.get(d.tenantId);
      if (!tenant) continue;
      const allowed = allowedBranches(d);
      out.push(...(await new Catalog(tenant).clinics()).filter((cl) => allowed.has(cl.branchId)));
    }
    return c.json(envelope(out, { source: 'live' }));
  });

  r.get('/doctor/schedule', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    const { doctor, tenant } = doctorInBranch(s, branchId);
    const date = (c.req.query('date') ?? todayAlmaty(now())) as ISODate;
    if (!ISO_DAY.test(date) || Number.isNaN(Date.parse(date))) throw badRequest('Дата в формате ГГГГ-ММ-ДД.');
    const rows = (
      await tenant.client.getAllCursor<RawJournal>('journal', { master_id: doctor.userId, branch_id: branchId, day: date, limit: 100 }, 3, TTL.booking)
    ).filter((x) => x.master_id === doctor.userId && x.branch_id === branchId && dayTsToISO(x.day) === date);
    rows.sort((a, b) => a.timefrom - b.timefrom);
    const names = await new Catalog(tenant).resolvers();
    // Имена пациентов: по одному запросу на пациента, с кэшем на 10 минут. Метода выборки по списку ID в API нет.
    const people = new Map<number, string>();
    for (const id of new Set(rows.map((x) => x.patient_id))) people.set(id, (await patientRow(tenant, id))?.fio.trim() || 'Пациент');
    const list = rows.map((x) =>
      withLocal(mapJournal(x, { tenantId: tenant.config.id, serviceName: names.serviceName, doctorName: names.doctorName, patientName: people.get(x.patient_id) })),
    );
    return c.json(envelope(list, { source: 'live', tenantId: tenant.config.id, branchId }));
  });

  /**
   * Дни с приёмами врача в филиале: для отметок на ленте дат и подсказки «ближайший день с приёмами».
   * Один проход по журналу врача (до 5 страниц), отменённые не считаем.
   */
  r.get('/doctor/schedule/days', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    const { doctor, tenant } = doctorInBranch(s, branchId);
    const from = (c.req.query('from') ?? todayAlmaty(now())) as ISODate;
    const to = (c.req.query('to') ?? '99999') as ISODate;
    if (!ISO_DAY.test(from) || (to !== '99999' && !ISO_DAY.test(to))) throw badRequest('Дата в формате ГГГГ-ММ-ДД.');
    const rows = await tenant.client.getAllCursor<RawJournal>('journal', { master_id: doctor.userId, branch_id: branchId, limit: 100 }, 5, TTL.booking);
    const count = new Map<string, number>();
    for (const x of rows) {
      if (x.master_id !== doctor.userId || x.branch_id !== branchId || x.rec_status === 0) continue;
      const d = dayTsToISO(x.day);
      if (d >= from && d <= to) count.set(d, (count.get(d) ?? 0) + 1);
    }
    const days = [...count.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, n]) => ({ date, count: n }));
    return c.json(envelope(days, { source: 'live', tenantId: tenant.config.id, branchId }));
  });

  r.get('/doctor/patients/:patientId', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const patientId = Number(c.req.param('patientId'));
    const { tenant } = doctorInBranch(s, Number(c.req.query('branchId')));
    await assertCareRelation(registry, s, tenant.config.id, patientId);
    const p = await patientRow(tenant, patientId);
    if (!p) throw notFound('Карточка не найдена.');
    const profile: PatientProfile = {
      records: [{ tenantId: tenant.config.id, branchId: p.branch_id, patientId: p.id }],
      fullName: p.fio.trim(),
      phoneMasked: maskPhone(p.phone),
      iinMasked: maskIin(p.iin),
      birthDate: dobToISO(p.dob),
      sex: p.sex === 1 ? 'male' : p.sex === 0 ? 'female' : null,
    };
    return c.json(envelope(profile, { source: 'live', tenantId: tenant.config.id }));
  });

  r.get('/doctor/patients/:patientId/history', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const patientId = Number(c.req.param('patientId'));
    const { tenant } = doctorInBranch(s, Number(c.req.query('branchId')));
    const { doctor } = await assertCareRelation(registry, s, tenant.config.id, patientId);
    const allowed = allowedBranches(doctor);
    const visible = (branchId: number, doctorId: number) => allowed.has(branchId) || doctorId === doctor.userId;
    const journal = await patientJournal(tenant, patientId);
    const names = await new Catalog(tenant).resolvers();
    const appointments = journal
      .filter((x) => visible(x.branch_id, x.master_id))
      .map((x) => withLocal(mapJournal(x, { tenantId: tenant.config.id, serviceName: names.serviceName, doctorName: names.doctorName })))
      .sort((a, b) => (`${a.day} ${a.timeFrom}` < `${b.day} ${b.timeFrom}` ? 1 : -1));
    const signed = (await patientSignedProtocols(store, tenant, patientId, journal)).filter((p) => visible(p.branchId, p.doctorId));
    // Черновики видит только автор.
    const drafts = store
      .values<LocalProtocol>(LOCAL_PROTOCOLS)
      .filter((p) => p.tenantId === tenant.config.id && p.patientId === patientId && !p.final && p.doctorId === doctor.userId)
      .map(publicProtocol);
    const protocols: Protocol[] = [...signed, ...drafts].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const withFlags = appointments.map((a) => ({ ...a, hasProtocol: a.hasProtocol || protocols.some((p) => p.final && p.appointmentId === a.id) }));
    return c.json(envelope({ appointments: withFlags, protocols }, { source: 'live', tenantId: tenant.config.id }));
  });

  r.post('/doctor/appointments/:id/state', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const id = Number(c.req.param('id'));
    const body = (await c.req.json().catch(() => null)) as { state?: unknown } | null;
    const state = body?.state as VisitState;
    if (typeof state !== 'string' || !Object.hasOwn(NEXT, state)) throw badRequest('Неизвестный статус приёма.');
    if (!Number.isInteger(id) || id <= 0) throw notFound('Запись не найдена.');
    for (const doctor of s.doctors) {
      const tenant = registry.get(doctor.tenantId);
      if (!tenant) continue;
      const row = ((await tenant.client.get<RawJournal[]>('journal', { id, master_id: doctor.userId, limit: 5 }, 0)).Data ?? []).find(
        (x) => x.id === id && x.master_id === doctor.userId,
      );
      if (!row) continue;
      if (row.rec_status === 0) throw new GatewayError('CONFLICT', 409, 'Запись отменена.');
      const current = visitOf(tenant.config.id, id);
      if (current !== state && !NEXT[current].includes(state)) {
        throw new GatewayError('CONFLICT', 409, current === 'not_started' ? 'Сначала начните приём.' : 'Такой переход статуса невозможен.');
      }
      store.set<VisitRecord>(VISITS, `${tenant.config.id}:${id}`, { state, doctorId: doctor.userId, updatedAt: new Date(now()).toISOString() });
      const names = await new Catalog(tenant).resolvers();
      const patientName = (await patientRow(tenant, row.patient_id))?.fio.trim();
      const appt = withLocal(mapJournal(row, { tenantId: tenant.config.id, serviceName: names.serviceName, doctorName: names.doctorName, patientName }));
      return c.json(envelope({ ...appt, source: 'local' as const }, { source: 'local', tenantId: tenant.config.id, branchId: row.branch_id }));
    }
    throw notFound('Запись не найдена.');
  });

  return r;
}
