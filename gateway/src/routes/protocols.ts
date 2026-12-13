/**
 * Протоколы приёма (C-05, C-10).
 *
 * Пациент видит только свои протоколы и только подписанные: из MyDoc — `/patientseeing` со `status = 1`
 * (требование заказчика), из шлюза — подписанные врачом локальные протоколы. Принадлежность проверяем
 * по `patient_id` из сессии: фильтру API одному не доверяем.
 *
 * Связи протокола MyDoc с записью в API нет, поэтому запись подбираем сами (`linkAppointments`).
 * У локального протокола связь точная: врач заполняет его из своей записи.
 *
 * Шаблоны для врача строим из структуры подписанных протоколов клиники: разделы, подписи и типы полей,
 * варианты выбора и единицы. Значения всегда пустые — данные пациентов в шаблон не попадают.
 * Метода сохранения протокола в API нет (ответ менторов: «достаточно реализовать представление локально»),
 * поэтому протокол врача хранится в шлюзе: `source: 'local'`, `syncedToMis: false`.
 */
import { Hono } from 'hono';
import type { Protocol, ProtocolField, ProtocolSection, ProtocolTemplate, SaveProtocolRequest } from '../../../contracts/api.ts';
import { findDoctorVisit, ownPatientRecords } from '../core/access.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import type { DoctorRecord } from '../core/identity.ts';
import { GatewayError, badRequest, envelope, notFound } from '../core/http.ts';
import { sessionOf, type AuthVars, type SessionRecord, type Sessions } from '../core/session.ts';
import type { Store } from '../core/store.ts';
import type { Tenant, TenantRegistry } from '../core/tenants.ts';
import { ALMATY_OFFSET_SEC, mapSeeing, type RawJournal, type RawSeeing } from '../mydoc/mappers.ts';
import { activeDemoProtocolId, isDemoProtocolId } from '../care/demo-case.ts';

export interface ProtocolDeps {
  registry: TenantRegistry;
  sessions: Sessions;
  store: Store;
  now?: () => number;
}

/* ───────────── Привязка протокола MyDoc к записи ───────────── */

const dayOf = (unixSec: number) => Math.floor((unixSec + ALMATY_OFFSET_SEC) / 86400);
const EARLY_OPEN_SEC = 3600;
const secOfDay = (unixSec: number) => unixSec + ALMATY_OFFSET_SEC - dayOf(unixSec) * 86400;

/**
 * Привязка протоколов к записям: тот же пациент, врач, филиал и день по Алматы; запись не отменена и не «не пришёл».
 *
 * Однозначно: одна запись — не больше одного протокола. Протоколы дня разбираем по времени создания;
 * каждому достаётся последняя ещё свободная запись, начавшаяся до него, а если таких нет (протокол завели
 * заранее, не раньше чем за час) — ближайшая свободная следующая. Если свободных записей не осталось, связи нет (`null`):
 * лучше не показать приём, чем показать чужой.
 */
export function linkAppointments(seeings: RawSeeing[], journal: RawJournal[]): Map<number, number | null> {
  const out = new Map<number, number | null>();
  const taken = new Set<number>();
  const ordered = [...seeings].sort((a, b) => a.create_date - b.create_date || a.id - b.id);
  for (const s of ordered) {
    const day = dayOf(s.create_date);
    const created = secOfDay(s.create_date);
    const free = journal.filter(
      (r) =>
        !taken.has(r.id) &&
        r.patient_id === s.patient_id &&
        r.master_id === s.user_id &&
        r.branch_id === s.branch_id &&
        r.rec_status !== 0 &&
        r.status !== 3 &&
        dayOf(r.day) === day,
    );
    const before = free.filter((r) => r.timefrom <= created).sort((a, b) => b.timefrom - a.timefrom);
    // Вперёд — только если протокол открыт не раньше чем за час до начала приёма (врач готовится заранее).
    const after = free.filter((r) => r.timefrom > created && r.timefrom - created <= EARLY_OPEN_SEC).sort((a, b) => a.timefrom - b.timefrom);
    const pick = before[0] ?? after[0] ?? null;
    if (pick) taken.add(pick.id);
    out.set(s.id, pick?.id ?? null);
  }
  return out;
}

/** Одна запись: обёртка над `linkAppointments` для единичного протокола. */
export function linkAppointment(seeing: RawSeeing, journal: RawJournal[]): number | null {
  return linkAppointments([seeing], journal).get(seeing.id) ?? null;
}

/* ───────────── Шаблоны ───────────── */

/** Шаблон из подписанного протокола: структура остаётся, значения стираются. */
export function templateFrom(p: Protocol, specialty: string): ProtocolTemplate {
  const sections = p.sections.map((s, si) => ({
    order: si + 1,
    title: s.title,
    fields: s.fields.map((f, i) => ({
      key: `${si + 1}.${i}`,
      label: f.label,
      type: f.type,
      ...(f.options ? { options: f.options } : {}),
      ...(f.unit ? { unit: f.unit } : {}),
      required: isRequiredField(s.title, f, i === s.fields.findIndex((x) => TEXT_LIKE(x.type))),
      value: '',
    })),
  }));
  return { id: `mydoc-structure:${hash(p.title.toLowerCase())}`, title: p.title, specialty, sections, origin: 'mydoc_structure' };
}

/** Объединение вариантов одного шаблона: разделы по названию, поля по подписи, порядок — как встретились. */
export function mergeTemplates(a: ProtocolTemplate, b: ProtocolTemplate): ProtocolTemplate {
  const sections = a.sections.map((s) => ({ ...s, fields: s.fields.map((f) => ({ ...f })) }));
  for (const sb of b.sections) {
    const target = sections.find((s) => s.title === sb.title);
    if (!target) {
      sections.push({ ...sb, order: sections.length + 1, fields: sb.fields.map((f) => ({ ...f })) });
      continue;
    }
    for (const f of sb.fields) {
      const twin = target.fields.find((x) => x.label === f.label && x.type === f.type);
      if (!twin) target.fields.push({ ...f });
      else if (f.options) twin.options = [...new Set([...(twin.options ?? []), ...f.options])];
    }
  }
  const renumbered = sections.map((s, i) => ({
    ...s,
    order: i + 1,
    fields: s.fields.map((f, j) => ({ ...f, key: `${i + 1}.${j}` })),
  }));
  const specialty = a.specialty || b.specialty;
  return { ...a, id: `mydoc-structure:${hash(a.title.toLowerCase())}`, specialty, sections: renumbered };
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function parseProtocolId(raw: string): number {
  const m = /^(?:mydoc:)?(\d{1,12})$/.exec(raw);
  if (!m) throw notFound('Протокол не найден.');
  return Number(m[1]);
}

/* ───────────── Локальные протоколы врача ───────────── */

export const LOCAL_PROTOCOLS = 'protocols';

export interface LocalProtocol extends Protocol {
  templateId: string;
  updatedAt: string;
}

export const localProtocolKey = (tenantId: string, appointmentId: number) => `${tenantId}:${appointmentId}`;

export function localProtocolsOfPatient(store: Store, tenantId: string, patientId: number, demoCase?: string): LocalProtocol[] {
  const own = store.values<LocalProtocol>(LOCAL_PROTOCOLS).filter((p) => p.tenantId === tenantId && p.patientId === patientId);
  const active = activeDemoProtocolId(own, store.values<{ protocolId: string; status: string; decidedAt?: string }>('care_steps'), demoCase);
  return own.filter((p) => !isDemoProtocolId(p.id) || p.id === active);
}

const MAX_FIELD = 4000;
const MAX_TOTAL = 40000;

/** Значение поля: без управляющих символов (кроме перевода строки и табуляции), по символам, а не UTF-16. */
function cleanValue(v: unknown, multiline: boolean): string {
  const s = String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(multiline ? /[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu : /[\p{Cc}\p{Cf}]/gu, multiline ? '' : ' ');
  return Array.from(s.trim()).slice(0, MAX_FIELD).join('');
}

/**
 * Заполнение шаблона значениями врача. Структуру берём только из шаблона: лишние поля и разделы из запроса
 * отбрасываются, подписи и типы подменить нельзя. Выбор — только из вариантов, число — только число.
 */
/**
 * R37: обязательные поля протокола — диагноз (поле МКБ или «Диагноз») и заключение/рекомендации.
 * В конструкторе MyDoc признака обязательности нет, поэтому правило задаёт шлюз. Черновик сохраняется без них, подпись — нет.
 */
const REQUIRED_NAME = /^(диагноз|заключени|рекомендаци)/i;
const TEXT_LIKE = (t: string) => t === 'textarea' || t === 'text' || t === 'mkb';
export function isRequiredField(sectionTitle: string, f: { label: string; type: string }, firstTextInSection = false): boolean {
  if (f.type === 'mkb') return true;
  if (!TEXT_LIKE(f.type)) return false;
  // Поле с таким названием или первое текстовое поле раздела «Диагноз», «Заключение», «Рекомендации».
  return REQUIRED_NAME.test(f.label.trim()) || (REQUIRED_NAME.test(sectionTitle.trim()) && firstTextInSection);
}
const firstTextKey = (fields: Array<{ key: string; type: string }>) => fields.find((x) => TEXT_LIKE(x.type))?.key;

/** Обязательные поля без значения: пусто — можно подписывать. */
export function missingRequired(sections: ProtocolSection[]): string[] {
  return sections.flatMap((s) => s.fields.filter((f) => f.required && !String(f.value ?? '').trim()).map((f) => f.label.trim() || s.title));
}

export function fillTemplate(template: ProtocolTemplate, input: ProtocolSection[]): ProtocolSection[] {
  const given = new Map<string, unknown>();
  for (const s of Array.isArray(input) ? input : []) {
    for (const f of Array.isArray(s?.fields) ? s.fields : []) if (f && typeof f.key === 'string') given.set(f.key, f.value);
  }
  let total = 0;
  const sections = template.sections.map((s) => ({
    order: s.order,
    title: s.title,
    fields: s.fields.map((f, _i, all): ProtocolField => {
      let value = cleanValue(given.get(f.key), f.type === 'textarea');
      // Черновики до 12.12 хранили вариант с точкой на конце, как в конструкторе MyDoc («антефлексио.»).
      if (value && f.type === 'select2') value = value.replace(/\.+$/, '').trim();
      if (value && f.type === 'select2' && f.options && !f.options.includes(value)) {
        throw badRequest(`«${f.label}»: выберите вариант из списка.`);
      }
      if (value && f.type === 'numbers' && !/^-?\d{1,7}([.,]\d{1,3})?$/.test(value)) {
        throw badRequest(`«${f.label}»: нужно число.`);
      }
      total += value.length;
      return { ...f, required: f.required || isRequiredField(s.title, f, f.key === firstTextKey(all)), value };
    }),
  }));
  if (total > MAX_TOTAL) throw badRequest('Протокол слишком длинный.');
  if (total === 0) throw badRequest('Заполните хотя бы одно поле.');
  return sections;
}

/* ───────────── Чтение ───────────── */

/** Журнал пациента в клинике (перепроверка по patient_id). */
export async function patientJournal(tenant: Tenant, patientId: number): Promise<RawJournal[]> {
  const rows = await tenant.client.getAllCursor<RawJournal>('journal', { patient_id: patientId, limit: 100 }, 5, TTL.booking);
  return rows.filter((x) => x.patient_id === patientId);
}

/**
 * Подписанные протоколы пациента в одной клинике: MyDoc (status=1) и подписанные локальные.
 * Права не проверяет — это делает вызывающий маршрут через core/access.ts.
 */
export async function patientSignedProtocols(store: Store, tenant: Tenant, patientId: number, journal?: RawJournal[], demoCase?: string): Promise<Protocol[]> {
  const [rows, jr, names] = await Promise.all([
    tenant.client.getAllCursor<RawSeeing>('patientseeing', { patient_id: patientId, status: 1, limit: 100 }, 5, TTL.booking),
    journal ? Promise.resolve(journal) : patientJournal(tenant, patientId),
    new Catalog(tenant).resolvers(),
  ]);
  const seeings = rows.filter((x) => x.patient_id === patientId && x.status === 1);
  const links = linkAppointments(seeings, jr);
  const out: Protocol[] = seeings.map((x) => ({
    ...mapSeeing(x, { tenantId: tenant.config.id, doctorName: names.doctorName, appointmentId: links.get(x.id) ?? null }),
    appointmentLink: links.get(x.id) ? ('inferred' as const) : null,
  }));
  for (const p of localProtocolsOfPatient(store, tenant.config.id, patientId, demoCase)) if (p.final) out.push(publicProtocol(p));
  return out;
}

/* ───────────── Маршруты ───────────── */

export function protocolRoutes(deps: ProtocolDeps) {
  const r = new Hono<AuthVars>();
  const { registry, sessions, store } = deps;
  const now = deps.now ?? Date.now;
  // Кэшируем готовые шаблоны (без значений), а не сырые протоколы: полные протоколы в памяти шлюза не держим.
  const templateCache = new Map<string, { expires: number; list: ProtocolTemplate[] }>();

  const signedProtocols = (tenant: Tenant, patientId: number, demoCase?: string) => patientSignedProtocols(store, tenant, patientId, undefined, demoCase);

  /** Все подписанные протоколы карточек пациента из сессии. */
  const ownProtocols = async (s: SessionRecord, branchId?: number): Promise<Protocol[]> => {
    const out: Protocol[] = [];
    for (const rec of ownPatientRecords(s)) {
      const tenant = registry.get(rec.tenantId);
      if (!tenant) continue;
      for (const p of await signedProtocols(tenant, rec.patientId, s.demoCase)) if (branchId === undefined || p.branchId === branchId) out.push(p);
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  };

  r.get('/patient/protocols', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const q = c.req.query('branchId');
    const branchId = q ? Number(q) : undefined;
    if (branchId !== undefined && (!Number.isInteger(branchId) || branchId <= 0)) throw badRequest('Неверный филиал.');
    return c.json(envelope(await ownProtocols(s, branchId), { source: 'live' }));
  });

  r.get('/patient/protocols/:id', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const raw = c.req.param('id');
    const id = raw.startsWith('local:') ? raw : `mydoc:${parseProtocolId(raw)}`;
    // Номера протоколов разных клиник могут совпасть: клинику уточняет tenantId (из списка протоколов).
    const tenantId = c.req.query('tenantId');
    const found = (await ownProtocols(s)).find((p) => p.id === id && (!tenantId || p.tenantId === tenantId));
    if (!found) throw notFound('Протокол не найден.');
    return c.json(envelope(found, { source: found.source, tenantId: found.tenantId, branchId: found.branchId }));
  });

  /* ── Врач ── */

  /** Шаблоны филиала. Врачу нужна должность или график в этом филиале. */
  const templatesFor = async (tenant: Tenant, branchId: number): Promise<ProtocolTemplate[]> => {
    const cacheKey = `${tenant.config.id}:${branchId}`;
    const cached = templateCache.get(cacheKey);
    if (cached && cached.expires > now()) return cached.list;
    const catalog = new Catalog(tenant);
    const [allRows, names, positions, userPositions] = await Promise.all([
      tenant.client.getAllCursor<RawSeeing>('patientseeing', { status: 1, limit: 100 }, 3, 0),
      catalog.resolvers(),
      catalog.positions(),
      catalog.userPositions(),
    ]);
    const posName = new Map(positions.map((p) => [p.id, p.name.trim()]));
    const specialtyOf = (userId: number) =>
      [...new Set(userPositions.filter((u) => u.user_id === userId && u.branch_id === branchId).map((u) => posName.get(Number(u.pos_id))))]
        .filter((n): n is string => !!n && !/администр|регистрат|кассир/i.test(n))
        .join(', ');
    // Шаблоны филиала; если в филиале ещё нет ни одного подписанного протокола — шаблоны всей клиники.
    const signed = allRows.filter((x) => x.status === 1);
    const inBranch = signed.filter((x) => x.branch_id === branchId);
    const rows = inBranch.length > 0 ? inBranch : signed;
    // Протоколы одного шаблона на стенде различаются набором заполненных разделов,
    // поэтому варианты с одинаковым названием сливаем в один полный шаблон.
    const byTitle = new Map<string, ProtocolTemplate>();
    for (const x of rows) {
      const p = mapSeeing(x, { tenantId: tenant.config.id, doctorName: names.doctorName });
      if (p.sections.every((sec) => sec.fields.length === 0)) continue;
      const t = templateFrom(p, specialtyOf(x.user_id));
      const key = t.title.toLowerCase();
      byTitle.set(key, byTitle.has(key) ? mergeTemplates(byTitle.get(key)!, t) : t);
    }
    const list = [...byTitle.values()].sort((a, b) => a.title.localeCompare(b.title, 'ru'));
    templateCache.set(cacheKey, { expires: now() + TTL.reference, list });
    return list;
  };

  const doctorInBranch = (s: SessionRecord, branchId: number): { doctor: DoctorRecord; tenant: Tenant } => {
    if (!Number.isInteger(branchId) || branchId <= 0) throw badRequest('Выберите филиал.');
    const doctor = s.doctors.find((d) => d.branchIds.includes(branchId) || d.scheduleBranchIds.includes(branchId));
    const tenant = doctor && registry.get(doctor.tenantId);
    if (!doctor || !tenant) throw notFound('Филиал не найден.');
    return { doctor, tenant };
  };

  /** Запись этого врача (не отменённая). Чужая или несуществующая — 404. */
  const ownVisit = async (s: SessionRecord, appointmentId: number): Promise<{ doctor: DoctorRecord; tenant: Tenant; row: RawJournal }> => {
    const visit = await findDoctorVisit(registry, s, appointmentId);
    if (visit.row.rec_status === 0) throw new GatewayError('CONFLICT', 409, 'Запись отменена.');
    return visit;
  };

  r.get('/doctor/templates', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const branchId = Number(c.req.query('branchId'));
    // Шаблоны — не медданные пациента: достаточно должности или графика врача в этом филиале.
    const { tenant } = doctorInBranch(s, branchId);
    return c.json(envelope(await templatesFor(tenant, branchId), { source: 'live', tenantId: tenant.config.id, branchId }));
  });

  /** Протокол врача к своей записи (черновик или подписанный), если есть. */
  r.get('/doctor/appointments/:id/protocol', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const { tenant, row } = await ownVisit(s, Number(c.req.param('id')));
    const p = store.get<LocalProtocol>(LOCAL_PROTOCOLS, localProtocolKey(tenant.config.id, row.id)) ?? null;
    return c.json(envelope(p ? publicProtocol(p) : null, { source: 'local', tenantId: tenant.config.id, branchId: row.branch_id }));
  });

  /**
   * Сохранение протокола по шаблону. Черновик можно править сколько угодно; подписанный — нет (409):
   * его уже видит пациент. Один протокол на запись.
   */
  r.post('/doctor/protocols', sessions.require('doctor'), async (c) => {
    const s = sessionOf(c);
    const body = (await c.req.json().catch(() => null)) as Partial<SaveProtocolRequest> | null;
    if (!body || typeof body !== 'object') throw badRequest('Пустой запрос.');
    const { doctor, tenant, row } = await ownVisit(s, Number(body.appointmentId));
    if (typeof body.templateId !== 'string') throw badRequest('Выберите шаблон.');
    const template = (await templatesFor(tenant, row.branch_id)).find((t) => t.id === body.templateId);
    if (!template) throw badRequest('Шаблон не найден. Обновите список шаблонов.');
    const sections = fillTemplate(template, body.sections as ProtocolSection[]);
    if (body.final === true) {
      const missing = missingRequired(sections);
      if (missing.length) throw badRequest(`Перед подписью заполните: ${[...new Set(missing)].join(', ')}. Черновик можно сохранить и без них.`);
    }
    const key = localProtocolKey(tenant.config.id, row.id);
    const existing = store.get<LocalProtocol>(LOCAL_PROTOCOLS, key);
    if (existing?.final) throw new GatewayError('CONFLICT', 409, 'Протокол уже подписан, его видит пациент. Изменить его нельзя.');
    const names = await new Catalog(tenant).resolvers();
    const stamp = new Date(now()).toISOString();
    const protocol: LocalProtocol = {
      id: existing?.id ?? `local:${crypto.randomUUID()}`,
      tenantId: tenant.config.id,
      branchId: row.branch_id,
      patientId: row.patient_id,
      doctorId: doctor.userId,
      doctorName: names.doctorName(doctor.userId),
      appointmentId: row.id,
      appointmentLink: 'exact',
      title: template.title,
      createdAt: existing?.createdAt ?? stamp,
      final: body.final === true,
      sections,
      source: 'local',
      syncedToMis: false,
      templateId: template.id,
      updatedAt: stamp,
    };
    store.set(LOCAL_PROTOCOLS, key, protocol);
    return c.json(envelope(publicProtocol(protocol), { source: 'local', tenantId: tenant.config.id, branchId: row.branch_id }));
  });

  return r;
}

/** Протокол для ответа: без служебных полей хранилища. */
export function publicProtocol(p: LocalProtocol | Protocol): Protocol {
  const { templateId: _t, updatedAt: _u, ...rest } = p as LocalProtocol;
  return rest;
}
