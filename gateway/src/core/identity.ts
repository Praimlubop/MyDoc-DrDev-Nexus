/**
 * Кто стоит за номером телефона. Источник — MyDoc:
 *  - пациент: `/patients?phone=` у каждого подписчика (ИИН — уникальный идентификатор, телефон — для входа);
 *  - врач: `/users`, где `username` — телефон сотрудника; филиалы — из `/userpositions`.
 *    График (`/worktime`) показывает, где врач принимает, но прав на медданные филиала не даёт.
 * Врач и пациент — разные сущности MyDoc (ответ менторов); один телефон может быть у обоих.
 */
import type { ISODate, PatientProfile, DoctorProfile } from '../../../contracts/api.ts';
import { maskIin, maskPhone, normalizePhone, type RawPatient } from '../mydoc/mappers.ts';
import { Catalog, TTL } from './catalog.ts';

import type { TenantRegistry } from './tenants.ts';

const NON_CLINICAL = /администратор|регистратор|кассир|бухгалтер|менеджер|оператор|директор/i;

export interface PatientRecord {
  tenantId: string;
  branchId: number;
  patientId: number;
}

export interface DoctorRecord {
  tenantId: string;
  userId: number;
  /** Филиалы клинических должностей (`/userpositions`). */
  branchIds: number[];
  /** Филиалы, где есть график приёма (`/worktime`). Только для расписания, не для доступа к данным. */
  scheduleBranchIds: number[];
}

export interface Identity {
  phone: string;
  patients: PatientRecord[];
  doctors: DoctorRecord[];
}

export async function findPatients(registry: TenantRegistry, phone: string): Promise<Array<PatientRecord & { raw: RawPatient }>> {
  const out: Array<PatientRecord & { raw: RawPatient }> = [];
  for (const tenant of registry.all()) {
    const res = await tenant.client.get<RawPatient[]>('patients', { phone, limit: 20 });
    for (const p of res.Data ?? []) {
      // MyDoc ищет по подстроке — сверяем номер полностью.
      if (normalizePhone(p.phone ?? '') !== phone) continue;
      out.push({ tenantId: tenant.config.id, branchId: p.branch_id, patientId: p.id, raw: p });
    }
  }
  return out;
}

export async function findDoctors(registry: TenantRegistry, phone: string): Promise<DoctorRecord[]> {
  const out: DoctorRecord[] = [];
  for (const tenant of registry.all()) {
    const catalog = new Catalog(tenant);
    const users = await catalog.users();
    const user = users.find((u) => normalizePhone(u.username ?? '') === phone);
    if (!user) continue;
    const [ups, positions] = await Promise.all([catalog.userPositions(), catalog.positions()]);
    const mine = ups.filter((p) => p.user_id === user.id);
    const posName = new Map(positions.map((p) => [p.id, p.name]));
    // Врач = есть хотя бы одна клиническая должность (администратор, кассир и т. п. — не врачи).
    const clinical = mine.filter((p) => !NON_CLINICAL.test(posName.get(Number(p.pos_id)) ?? ''));
    if (clinical.length === 0) continue;
    // Должность и график — разные вещи. На стенде врач 437 привязан к филиалу 2, а принимает и в 19:
    // филиал 19 попадает в расписание, но не в права. Доступ к медданным — через запись пациента к врачу (access.ts).
    const wt = await tenant.client.get<Array<{ branch_id: number }>>('worktime', { doc_id: user.id, limit: 200 }, TTL.reference);
    const uniq = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);
    out.push({
      tenantId: tenant.config.id,
      userId: user.id,
      branchIds: uniq(clinical.map((p) => p.branch_id)),
      scheduleBranchIds: uniq((wt.Data ?? []).map((w) => w.branch_id)),
    });
  }
  return out;
}

export async function resolveIdentity(registry: TenantRegistry, rawPhone: string): Promise<Identity> {
  const phone = normalizePhone(rawPhone);
  const [patients, doctors] = await Promise.all([findPatients(registry, phone), findDoctors(registry, phone)]);
  return { phone, patients: patients.map(({ raw: _raw, ...r }) => r), doctors };
}

export function dobToISO(dob: string | null): ISODate | null {
  if (!dob) return null;
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(dob);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(dob) ? dob : null;
}

/** Профиль пациента. Полный ИИН и телефон наружу не отдаём. По документации MyDoc пол: 1 — мужской, 0 — женский. */
export async function patientProfile(registry: TenantRegistry, phone: string): Promise<PatientProfile | undefined> {
  const found = await findPatients(registry, phone);
  if (found.length === 0) return undefined;
  const p = found[0].raw;
  return {
    records: found.map(({ tenantId, branchId, patientId }) => ({ tenantId, branchId, patientId })),
    fullName: p.fio.trim(),
    phoneMasked: maskPhone(phone),
    iinMasked: maskIin(p.iin),
    birthDate: dobToISO(p.dob),
    sex: p.sex === 1 ? 'male' : p.sex === 0 ? 'female' : null,
  };
}

export async function doctorProfile(registry: TenantRegistry, doctors: DoctorRecord[]): Promise<DoctorProfile | undefined> {
  const first = doctors[0];
  if (!first) return undefined;
  const tenant = registry.get(first.tenantId);
  if (!tenant) return undefined;
  const catalog = new Catalog(tenant);
  const [users, positions, ups] = await Promise.all([catalog.users(), catalog.positions(), catalog.userPositions()]);
  const posName = new Map(positions.map((p) => [p.id, p.name.trim()]));
  return {
    userId: first.userId,
    fullName: users.find((u) => u.id === first.userId)?.fullname.trim() ?? 'Врач',
    positions: [
      ...new Set(ups.filter((u) => u.user_id === first.userId).map((u) => posName.get(Number(u.pos_id)) ?? '').filter(Boolean)),
    ],
    branches: doctors.flatMap((d) => d.branchIds.map((branchId) => ({ tenantId: d.tenantId, branchId }))),
    scheduleBranches: doctors.flatMap((d) => (d.scheduleBranchIds ?? []).map((branchId) => ({ tenantId: d.tenantId, branchId }))),
  };
}
