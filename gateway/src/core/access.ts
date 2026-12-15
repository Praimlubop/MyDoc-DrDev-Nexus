/**
 * Политика доступа к данным пациента. Все маршруты с персональными и медицинскими данными
 * проходят через эти функции.
 *
 * 1. Идентификаторы (patient_id, user_id, tenant_id) берутся из сессии. Если клиент указывает,
 *    какую из своих карточек открыть, номер сверяется с сессией.
 * 2. Пациент видит только свои карточки. Чужая карточка — 404, чтобы не раскрывать, что она существует.
 * 3. Врач видит медданные пациента, только если у пациента есть запись к этому врачу (связь «врач — пациент»).
 *    Ни должность в филиале, ни график приёма сами по себе доступа к карточкам не дают.
 * 4. Финансовые данные (платежи, бонусы) — только пациенту и только свои. Врачу — нет.
 * 5. Руководитель клиники (роль manager) видит только агрегаты своей клиники из `assertManagerAccess`: ни карточек,
 *    ни протоколов, ни записи. Роль выдаётся только учётной записью из секрета MANAGER_ACCOUNTS; врач и пациент её не получают.
 *
 * Ответ MyDoc перепроверяется по полям: фильтру API одному не доверяем.
 */
import type { DoctorRecord, PatientRecord } from './identity.ts';
import { TTL } from './catalog.ts';
import { GatewayError, notFound } from './http.ts';
import type { SessionRecord } from './session.ts';
import type { Tenant, TenantRegistry } from './tenants.ts';
import type { RawJournal } from '../mydoc/mappers.ts';

/** Руководителю чужие разделы не существуют (404): роль manager не открывает карточки, протоколы и запись. */
const wrongRole = (role: 'patient' | 'doctor', s: SessionRecord) =>
  s.activeRole === 'manager'
    ? notFound('Раздел не найден.')
    : new GatewayError('FORBIDDEN', 403, role === 'patient' ? 'Переключитесь на роль пациента.' : 'Переключитесь на роль врача.');

const hiddenCard = () => notFound('Карточка не найдена.');

/** Карточки пациента из сессии. Фильтр сужает выбор, но не расширяет его. */
export function ownPatientRecords(s: SessionRecord, filter: { tenantId?: string; branchId?: number } = {}): PatientRecord[] {
  if (s.activeRole !== 'patient') throw wrongRole('patient', s);
  return s.patients.filter(
    (p) => (filter.tenantId === undefined || p.tenantId === filter.tenantId) && (filter.branchId === undefined || p.branchId === filter.branchId),
  );
}

/** Одна своя карточка. Чужой или несуществующий номер — одинаковый ответ 404. */
export function ownPatientRecord(s: SessionRecord, tenantId: string, patientId: number): PatientRecord {
  const rec = ownPatientRecords(s).find((p) => p.tenantId === tenantId && p.patientId === patientId);
  if (!rec) throw hiddenCard();
  return rec;
}

/**
 * Карточка для записи по шагу плана: шаг подтверждён врачом и относится к своей карточке.
 * Иначе 404, как несуществующий шаг: чужой шаг и черновик врача не отличаются от отсутствующего.
 */
export function ownCareStepRecord(s: SessionRecord, step: { tenantId: string; patientId: number; status: string } | undefined): PatientRecord {
  if (s.activeRole !== 'patient') throw wrongRole('patient', s);
  const rec = step && step.status === 'confirmed' ? ownPatientRecords(s).find((p) => p.tenantId === step.tenantId && p.patientId === step.patientId) : undefined;
  if (!rec) throw notFound('Шаг плана не найден.');
  return rec;
}

/** Запись принадлежит одной из карточек пациента сессии. */
export function assertOwnAppointment(s: SessionRecord, tenantId: string, row: Pick<RawJournal, 'patient_id'>): PatientRecord {
  return ownPatientRecord(s, tenantId, row.patient_id);
}

/**
 * Своя запись пациента по номеру: ищем только в журналах карточек из сессии, владелец строки сверяется ещё раз.
 * `load` — загрузчик журнала (с кэшем маршрута). Чужой или несуществующий номер — одинаковый 404.
 */
export async function findOwnAppointment(
  registry: TenantRegistry,
  s: SessionRecord,
  appointmentId: number,
  load: (tenant: Tenant, patientId: number) => Promise<RawJournal[]>,
  records: PatientRecord[] = ownPatientRecords(s),
): Promise<{ tenant: Tenant; rec: PatientRecord; row: RawJournal }> {
  if (!Number.isInteger(appointmentId) || appointmentId <= 0) throw notFound('Запись не найдена.');
  for (const rec of records) {
    const tenant = registry.get(rec.tenantId);
    if (!tenant) continue;
    const row = (await load(tenant, rec.patientId)).find((x) => x.id === appointmentId);
    if (row) return { tenant, rec: assertOwnAppointment(s, rec.tenantId, row), row };
  }
  throw notFound('Запись не найдена.');
}

/** Запись врача из сессии по номеру: `master_id` сверяется с сессией. Чужая или несуществующая — 404. */
export async function findDoctorVisit(registry: TenantRegistry, s: SessionRecord, appointmentId: number): Promise<{ doctor: DoctorRecord; tenant: Tenant; row: RawJournal }> {
  if (s.activeRole !== 'doctor') throw wrongRole('doctor', s);
  if (!Number.isInteger(appointmentId) || appointmentId <= 0) throw notFound('Запись не найдена.');
  for (const doctor of s.doctors) {
    const tenant = registry.get(doctor.tenantId);
    if (!tenant) continue;
    const rows = (await tenant.client.get<RawJournal[]>('journal', { id: appointmentId, master_id: doctor.userId, limit: 5 }, 0)).Data ?? [];
    const row = rows.find((x) => x.id === appointmentId && x.master_id === doctor.userId);
    if (row) return { doctor, tenant, row };
  }
  throw notFound('Запись не найдена.');
}

export interface CareRelation {
  doctor: DoctorRecord;
  /** Записи пациента к этому врачу (не отменённые). */
  appointments: RawJournal[];
}

/**
 * Связь «врач — пациент»: у пациента есть неотменённая запись к врачу из сессии.
 * Без неё — 404, как будто карточки нет.
 */
export async function assertCareRelation(registry: TenantRegistry, s: SessionRecord, tenantId: string, patientId: number): Promise<CareRelation> {
  if (s.activeRole !== 'doctor') throw wrongRole('doctor', s);
  const doctor = s.doctors.find((d) => d.tenantId === tenantId);
  const tenant = registry.get(tenantId);
  if (!doctor || !tenant || !Number.isInteger(patientId) || patientId <= 0) throw hiddenCard();
  const res = await tenant.client.get<RawJournal[]>('journal', { patient_id: patientId, master_id: doctor.userId, limit: 50 }, TTL.booking);
  const appointments = (res.Data ?? []).filter((r) => r.patient_id === patientId && r.master_id === doctor.userId && r.rec_status !== 0);
  if (appointments.length === 0) throw hiddenCard();
  return { doctor, appointments };
}

/** Протокол или иной документ пациента, созданный в MyDoc: врач видит его только при связи с пациентом. */
export async function assertDoctorCanReadPatientDoc(
  registry: TenantRegistry,
  s: SessionRecord,
  tenantId: string,
  doc: { patient_id: number },
): Promise<CareRelation> {
  return assertCareRelation(registry, s, tenantId, doc.patient_id);
}

/** Финансы: только активная роль пациента. Врач и гость платежей не видят. */
export function assertFinanceAccess(s: SessionRecord): PatientRecord[] {
  if (s.activeRole === 'manager') throw notFound('Раздел не найден.');
  if (s.activeRole !== 'patient') throw new GatewayError('FORBIDDEN', 403, 'Платежи доступны только пациенту.');
  return ownPatientRecords(s);
}

/**
 * Строки MyDoc одной клиники, принадлежащие карточкам пациента сессии: владелец (`client_id`, `patient_id`)
 * сверяется с сессией. Фильтр запроса к API одному не доверяем — чужие строки отбрасываются здесь.
 */
export function ownRows<T>(s: SessionRecord, tenantId: string, rows: T[], owner: (row: T) => number): T[] {
  const ids = new Set(ownPatientRecords(s, { tenantId }).map((p) => p.patientId));
  return rows.filter((r) => ids.has(owner(r)));
}

/** Платёж принадлежит одной из карточек пациента сессии (`/journalpayments.client_id`). */
export function assertOwnPayment(s: SessionRecord, tenantId: string, row: { client_id: number }): PatientRecord {
  assertFinanceAccess(s);
  return ownPatientRecord(s, tenantId, row.client_id);
}

/**
 * Кабинет руководителя: только активная роль manager, клиника — из сессии (секрет MANAGER_ACCOUNTS), не из запроса.
 * Врач, пациент и гость получают 404, как будто раздела нет.
 */
export function assertManagerAccess(s: SessionRecord, registry: TenantRegistry): { tenant: Tenant } {
  const tenant = s.activeRole === 'manager' && s.roles.includes('manager') && s.managerTenantId ? registry.get(s.managerTenantId) : undefined;
  if (!tenant || !tenant.config.testStand) throw notFound('Раздел не найден.');
  return { tenant };
}
