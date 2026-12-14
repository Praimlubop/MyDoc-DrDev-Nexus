/**
 * Запись на приём: гость без регистрации и пациент из личного кабинета.
 *
 * Порядок для гостя — сначала личность, потом запись, потом сессия:
 *  1. Билет записи подтверждает телефон (код из WhatsApp), билет одноразовый.
 *  2. Проверка ИИН: формат, контрольная цифра, совпадение с датой рождения и полом.
 *  3. До записи ищем карточку по ИИН. Если она есть и телефон в ней другой — отказ,
 *     в MyDoc ничего не пишем. Если телефон тот же — записываем на существующую карточку (cl_id).
 *  4. Новую карточку создаём с `cl_need_update=0`: MyDoc не перезапишет данные найденного пациента.
 *  5. После записи сверяем телефон карточки ещё раз. Не совпал — отменяем запись, сессию не выдаём.
 *
 * Пациент меняет и отменяет только свои записи: запись ищется среди записей его карточек из сессии.
 * На демо-стенде писать в MyDoc могут только тестовые номера и не чаще лимита в час.
 */
import { classifyCondition, type ConditionKind } from '../care/condition-kind.ts';
import { Hono } from 'hono';
import type {
  Appointment,
  CancelRequest,
  CreateAppointmentRequest,
  GuestBookingRequest,
  GuestBookingResponse,
  HHMM,
  ISODate,
  RescheduleRequest,
  AlternativesResponse,
  SlotSuggestion,
} from '../../../contracts/api.ts';
import { findOwnAppointment, ownCareStepRecord, ownPatientRecords } from '../core/access.ts';
import { getCredential, setCredential, temporaryPassword } from '../core/credentials.ts';
import { KeyedLock } from '../core/lock.ts';
import { MyDocError } from '../mydoc/client.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import { hmac, verifyToken } from '../core/crypto.ts';
import { GatewayError, badRequest, envelope, notFound } from '../core/http.ts';
import { resolveIdentity, type PatientRecord } from '../core/identity.ts';
import { parseIin } from '../core/iin.ts';
import { sessionOf, unauthenticated, type AuthVars, type SessionRecord, type Sessions } from '../core/session.ts';
import type { Store } from '../core/store.ts';
import type { Tenant, TenantRegistry } from '../core/tenants.ts';
import {
  hhmmToSec,
  mapDoctor,
  mapJournal,
  normalizePhone,
  sliceWindows,
  todayAlmaty,
  type RawAvailability,
  type RawBookingStaff,
  type RawJournal,
  type RawPatient,
} from '../mydoc/mappers.ts';
import { resolveBranch } from './public.ts';

export interface BookingDeps {
  registry: TenantRegistry;
  store: Store;
  sessions: Sessions;
  secret: string;
  demoMode: boolean;
  demoPhones: ReadonlySet<string>;
  demoWritesPerHour?: number;
  /** Лимит изменений записей на одну демо-сессию (эксперта). Общий лимит на номер — demoWritesPerHour. */
  demoSessionWritesPerHour?: number;
  now?: () => number;
}

interface RawCreated {
  id: number; day: string; time_from: string; time_to: string; master_id: number; patient_id: number;
  is_new_patient: boolean; total_cost: number; duration: number;
}

interface IdemRecord { state: 'pending' | 'done'; body?: unknown; at: number }
/** Результат гостевой записи в журнале идемпотентности: без сессии и пароля. */
interface StoredGuestResult extends Omit<GuestBookingResponse, 'session' | 'demoPassword'> {
  patient: PatientRecord;
  /** Сессия, выданная последним ответом: при повторе она гасится, чтобы повторы не множили сессии. */
  sid?: string;
}

const ALMATY_OFFSET_MS = 5 * 3600_000;
const IDEM_TTL_MS = 24 * 3600_000;
const PENDING_TTL_MS = 60_000;

const identityMismatch = () =>
  new GatewayError(
    'IDENTITY_MISMATCH',
    409,
    'Этот ИИН уже есть в клинике с другим номером телефона. Войдите по номеру из карточки или обратитесь в регистратуру.',
  );

/* ───────────── Проверка входных данных ───────────── */

export function parseDay(raw: unknown): ISODate {
  const s = String(raw ?? '');
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw badRequest('Некорректная дата.');
  return s;
}

export function parseTime(raw: unknown): HHMM {
  const s = String(raw ?? '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw badRequest('Некорректное время.');
  return s;
}

function parseId(raw: unknown, what: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`Некорректный ${what}.`);
  return n;
}

function parseServiceIds(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) throw badRequest('Выберите от 1 до 10 услуг.');
  return [...new Set(raw.map((x) => parseId(x, 'номер услуги')))];
}

function parseName(raw: unknown): string {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (s.length < 3 || s.length > 200 || !/^[\p{L}][\p{L}\s'’-]*$/u.test(s) || s.split(' ').length < 2) {
    throw badRequest('Введите фамилию и имя буквами.');
  }
  return s;
}

/** DD.MM.YYYY → { dmy, iso }; дата в прошлом, возраст до 120 лет. */
function parseBirthDate(raw: unknown, nowMs: number): { dmy: string; iso: ISODate } {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(raw ?? ''));
  const iso = m ? `${m[3]}-${m[2]}-${m[1]}` : '';
  const d = new Date(`${iso}T00:00:00Z`);
  const today = todayAlmaty(nowMs);
  if (!m || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso || iso > today || Number(m[3]) < Number(today.slice(0, 4)) - 120) {
    throw badRequest('Введите дату рождения в формате ДД.ММ.ГГГГ.');
  }
  return { dmy: String(raw), iso };
}

function assertFuture(day: ISODate, time: HHMM, nowMs: number) {
  const startMs = Date.parse(`${day}T00:00:00Z`) + hhmmToSec(time) * 1000 - ALMATY_OFFSET_MS;
  if (startMs <= nowMs) throw badRequest('Это время уже прошло. Выберите другое.');
}

function parseIdemKey(raw: unknown): string {
  const s = String(raw ?? '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(s)) throw badRequest('Повторите запись: не хватает ключа запроса.');
  return s;
}

/* ───────────── Маршруты ───────────── */

const CANCEL_REASONS: Record<NonNullable<CancelRequest['reason']>, string> = {
  patient_changed_plans: 'изменились планы',
  feeling_better: 'стало лучше',
  inconvenient_time: 'неудобное время',
  other: 'другое',
};

/**
 * Текст для MyDoc при отмене из приложения. Причина — только из списка,
 * комментарий пациента — одной строкой, без управляющих символов, до 200 знаков.
 */
export function cancelNote(reason?: string, comment?: string): { callingRes: string; comment: string } {
  const label = reason && Object.hasOwn(CANCEL_REASONS, reason) ? CANCEL_REASONS[reason as keyof typeof CANCEL_REASONS] : '';
  // Режем по символам, а не по UTF-16: половинка эмодзи ломает encodeURIComponent при запросе к MyDoc.
  // \p{Cc} — управляющие (в том числе C1), \p{Cf} — форматирующие (смена направления текста и т. п.).
  const clean = Array.from((comment ?? '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim())
    .slice(0, 200)
    .join('')
    .trim();
  const parts = [label && `Причина: ${label}.`, clean && `Комментарий пациента: «${clean}».`].filter(Boolean).join(' ');
  return {
    callingRes: ['Звонка не было: пациент сам отменил запись в мобильном приложении.', parts].filter(Boolean).join(' '),
    comment: ['Отменено пациентом в мобильном приложении.', parts].filter(Boolean).join(' '),
  };
}

export function bookingRoutes(deps: BookingDeps) {
  const r = new Hono<AuthVars>();
  const now = deps.now ?? Date.now;
  const { store, registry, sessions } = deps;
  const writesPerHour = deps.demoWritesPerHour ?? 20;
  const sessionWritesPerHour = deps.demoSessionWritesPerHour ?? 5;

  /** Демо-стенд общий для всех команд: пишем только с тестовых номеров и не чаще лимита. */
  const demoWriteGuard = (phone: string, sid?: string) => {
    if (!deps.demoMode) return () => undefined;
    if (!deps.demoPhones.has(phone)) {
      throw new GatewayError('FORBIDDEN', 403, 'На демо-стенде записываться можно только с тестовых номеров.');
    }
    // Два лимита: на сессию (каждому эксперту свои 5 в час) и общий защитный на номер (20 в час).
    const recent = (key: string, col: string) => {
      const rec = store.get<{ times: number[] }>(col, key) ?? { times: [] };
      rec.times = rec.times.filter((t) => t > now() - 3600_000);
      return rec;
    };
    const rec = recent(phone, 'demoWrites');
    const own = sid ? recent(sid, 'demoSessionWrites') : null;
    if (rec.times.length >= writesPerHour) {
      throw new GatewayError('RATE_LIMITED', 429, 'На демо-стенде общий лимит изменений записей. Попробуйте позже.');
    }
    if (own && own.times.length >= sessionWritesPerHour) {
      throw new GatewayError('RATE_LIMITED', 429, `В демо-сессии можно изменить записи не больше ${sessionWritesPerHour} раз в час.`);
    }
    return () => {
      rec.times.push(now());
      store.set('demoWrites', phone, rec);
      if (own && sid) {
        own.times.push(now());
        store.set('demoSessionWrites', sid, own);
      }
    };
  };

  /**
   * Общий демо-аккаунт (вход кнопкой «Войти как пациент» или из Nexus): отменять и переносить можно только записи,
   * созданные в этой же сессии. Записи демо-пациента, на которых держится сценарий других экспертов, не трогаем.
   */
  const DEMO_OWN = 'demoOwnAppointments';
  const sharedDemo = (s: SessionRecord) => !!deps.demoMode && s.authMethod === 'demo';
  const assertDemoOwn = (s: SessionRecord, id: number) => {
    if (sharedDemo(s) && !(store.get<number[]>(DEMO_OWN, s.sid) ?? []).includes(id)) {
      throw new GatewayError('FORBIDDEN', 403, 'Это общий демо-аккаунт: отменить или перенести можно только запись, созданную в этой сессии.');
    }
  };
  const rememberDemoOwn = (s: SessionRecord, id: number) => {
    if (sharedDemo(s)) store.set(DEMO_OWN, s.sid, [...(store.get<number[]>(DEMO_OWN, s.sid) ?? []), id].slice(-50));
  };

  /** Идемпотентность: повтор того же нажатия возвращает тот же результат, а не вторую запись. */
  /** Запросы на запись одного пациента в один слот и одного гостя выполняются по очереди (core/lock.ts). */
  const writeLock = new KeyedLock();

  const idem = (scope: string, phone: string, key: string) => {
    const id = `${scope}:${phone}:${key}`;
    const prev = store.get<IdemRecord>('idem', id);
    if (prev?.state === 'done' && prev.at > now() - IDEM_TTL_MS) return { replay: prev.body, finish: () => undefined, abort: () => undefined };
    if (prev?.state === 'pending' && prev.at > now() - PENDING_TTL_MS) {
      throw new GatewayError('CONFLICT', 409, 'Запись уже оформляется. Подождите несколько секунд.', true);
    }
    store.set<IdemRecord>('idem', id, { state: 'pending', at: now() });
    return {
      replay: undefined,
      finish: (body: unknown) => store.set<IdemRecord>('idem', id, { state: 'done', body, at: now() }),
      abort: () => store.delete('idem', id),
    };
  };

  /** Записи одной карточки. Ответ MyDoc перепроверяем по patient_id. */
  const journalOf = async (tenant: Tenant, patientId: number): Promise<RawJournal[]> => {
    const rows = await tenant.client.getAllCursor<RawJournal>('journal', { patient_id: patientId, limit: 100 }, 5, TTL.booking);
    return rows.filter((row) => row.patient_id === patientId);
  };

  const toAppointment = async (tenant: Tenant, row: RawJournal): Promise<Appointment> => {
    const names = await new Catalog(tenant).resolvers();
    return mapJournal(row, { tenantId: tenant.config.id, ...names });
  };

  /** Запись из ответа MyDoc, если журнал ещё не успел её показать. */
  const fromCreated = async (tenant: Tenant, branchId: number, serviceIds: number[], c: RawCreated): Promise<Appointment> => {
    const catalog = new Catalog(tenant);
    const [names, services] = await Promise.all([catalog.resolvers(), catalog.services()]);
    const price = new Map(services.map((s) => [s.id, Number(s.cost) || 0]));
    return {
      id: c.id,
      tenantId: tenant.config.id,
      branchId,
      patientId: c.patient_id,
      doctorId: c.master_id,
      doctorName: names.doctorName(c.master_id),
      services: serviceIds.map((id) => ({ id, name: names.serviceName(id), price: price.get(id) ?? 0 })),
      day: c.day,
      timeFrom: c.time_from,
      timeTo: c.time_to,
      durationMin: Math.round((c.duration ?? 0) / 60),
      totalPrice: Number(c.total_cost) || 0,
      status: 'waiting',
      hasProtocol: false,
      source: 'live',
    };
  };

  const freshAppointment = async (tenant: Tenant, branchId: number, serviceIds: number[], c: RawCreated) => {
    tenant.client.invalidate('journal');
    const row = (await journalOf(tenant, c.patient_id)).find((x) => x.id === c.id);
    return row ? toAppointment(tenant, row) : fromCreated(tenant, branchId, serviceIds, c);
  };

  /**
   * Та же запись уже есть в MyDoc (тот же пациент, филиал, врач, день и время, не отменена)?
   * Защита от двойной записи, которую ключ идемпотентности не ловит: ответ MyDoc потерялся по сети,
   * или повтор пришёл через другой шлюз (облако ↔ резервный туннель). MyDoc общий — проверяем по нему.
   */
  const sameActive = async (tenant: Tenant, patientId: number, body: { branch_id: number; master_id: number; day: string; time_from: string }) => {
    tenant.client.invalidate('journal');
    const dayTs = Date.parse(`${body.day}T00:00:00+05:00`) / 1000;
    const [hh, mm] = body.time_from.split(':').map(Number);
    const sec = hh * 3600 + mm * 60;
    return (await journalOf(tenant, patientId)).find(
      (r) => r.rec_status !== 0 && r.branch_id === body.branch_id && r.master_id === body.master_id && r.day === dayTs && r.timefrom === sec,
    );
  };

  /** Своя запись пациента: ищем только среди записей карточек из сессии. */
  const findOwn = (s: SessionRecord, id: number) => findOwnAppointment(registry, s, id, journalOf);

  const assertChangeable = (row: RawJournal) => {
    if (row.rec_status === 0) throw new GatewayError('CONFLICT', 409, 'Запись уже отменена.');
    const startMs = row.day * 1000 + row.timefrom * 1000;
    if (startMs <= now()) throw new GatewayError('CONFLICT', 409, 'Приём уже начался или прошёл.');
  };

  const slotBase = async (b: { branchId: unknown; doctorId: unknown; serviceIds: unknown; day: unknown; timeFrom: unknown }) => {
    const branchId = parseId(b.branchId, 'филиал');
    const doctorId = parseId(b.doctorId, 'врач');
    const serviceIds = parseServiceIds(b.serviceIds);
    const day = parseDay(b.day);
    const timeFrom = parseTime(b.timeFrom);
    assertFuture(day, timeFrom, now());
    const { tenant, catalog } = await resolveBranch(registry, branchId);
    const [source, countryId] = await Promise.all([catalog.sourceId(), catalog.countryIdKZ()]);
    return {
      tenant,
      branchId,
      serviceIds,
      body: { branch_id: branchId, master_id: doctorId, service_ids: serviceIds.join(','), day, time_from: timeFrom, country_id: countryId, source },
    };
  };

  /* ── Гость ── */

  r.post('/booking/guest', async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Partial<GuestBookingRequest>;

    // 1. Телефон подтверждён кодом, билет одноразовый.
    const ticketRaw = String(b.bookingTicket ?? '');
    const ticket = ticketRaw ? await verifyToken<{ phone: string; t: string; exp: number }>(deps.secret, ticketRaw) : null;
    const ticketId = ticketRaw ? await hmac(deps.secret, `ticket:${ticketRaw}`) : '';
    if (!ticket || ticket.t !== 'booking' || ticket.exp < now()) throw unauthenticated('Подтвердите номер телефона ещё раз.');
    const phone = normalizePhone(ticket.phone);
    const key = parseIdemKey(b.idempotencyKey);
    // Два одновременных запроса одного гостя — по очереди: иначе оба пройдут проверку билета до того, как он погашен.
    return writeLock.run(`guest:${phone}`, async () => {
      // Повтор того же нажатия (тот же ключ) возвращает готовый результат; новая запись по использованному билету — нет.
      const replay = store.get<IdemRecord>('idem', `guest:${phone}:${key}`);
      if (replay?.state === 'done' && replay.at > now() - IDEM_TTL_MS) {
        // Токены сессии в журнал не пишем: при повторе выдаём новую сессию тому же подтверждённому телефону.
        const stored = replay.body as StoredGuestResult;
        // Сессию даём только при действующем подтверждении этого телефона (билет проверен выше, живёт 20 минут);
        // ключ повтора без кода из WhatsApp ничего не даёт.
        const { patient, sid: prevSid, ...rest } = stored;
        const identity = await resolveIdentity(registry, phone);
        if (!identity.patients.some((p) => p.tenantId === patient.tenantId && p.patientId === patient.patientId)) identity.patients.push(patient);
        if (prevSid) sessions.revoke(prevSid);
        const session = await sessions.create(identity, ['patient'], 'patient', { authMethod: 'otp', demo: deps.demoMode && deps.demoPhones.has(phone) });
        store.set<IdemRecord>('idem', `guest:${phone}:${key}`, { ...replay, body: { ...stored, sid: (await sessions.fromAccessToken(session.accessToken)).sid } });
        return c.json(envelope({ ...rest, session } satisfies GuestBookingResponse, { source: 'live' }));
      }
      if (store.get('usedTickets', ticketId)) throw unauthenticated('Подтвердите номер телефона ещё раз.');
      const run = idem('guest', phone, key);

      try {
        // 2. Данные пациента.
        const fullName = parseName(b.fullName);
        const birth = parseBirthDate(b.birthDate, now());
        if (b.sex !== 'male' && b.sex !== 'female') throw badRequest('Укажите пол.');
        const resident = b.resident !== false;
        let iin: string | undefined;
        let passport: string | undefined;
        if (resident) {
          iin = String(b.iin ?? '').replace(/\D/g, '');
          const info = parseIin(iin);
          if (!info) throw badRequest('Проверьте ИИН: 12 цифр без ошибок.');
          if (info.birthDate !== birth.iso) throw badRequest('Дата рождения не совпадает с ИИН.');
          if (info.sex !== b.sex) throw badRequest('Пол не совпадает с ИИН.');
        } else {
          passport = String(b.passport ?? '').replace(/\s/g, '').toUpperCase();
          if (!/^[A-Z0-9]{5,20}$/.test(passport)) throw badRequest('Проверьте номер паспорта.');
        }
        const slot = await slotBase(b as Required<GuestBookingRequest>);
        const commitDemoWrite = demoWriteGuard(phone);
        const { tenant } = slot;

        // 3. Личность — до любой записи в MyDoc.
        let clId: number | undefined;
        if (iin) {
          const found = ((await tenant.client.get<RawPatient[]>('patients', { iin, limit: 20 })).Data ?? []).filter((p) => p.iin === iin);
          if (found.length) {
            const mine = found.find((p) => normalizePhone(p.phone ?? '') === phone);
            if (!mine) throw identityMismatch();
            clId = mine.id;
          }
        } else {
          const sameName = (x: string) => x.replace(/\s+/g, ' ').trim().toLowerCase();
          const found = ((await tenant.client.get<RawPatient[]>('patients', { phone, limit: 20 })).Data ?? []).find(
            (p) => normalizePhone(p.phone ?? '') === phone && sameName(p.fio) === sameName(fullName) && p.dob === birth.dmy,
          );
          clId = found?.id;
        }

        // 4. Запись. Новую карточку создаём без обновления найденной (cl_need_update=0).
        const body = clId
          ? { ...slot.body, cl_id: clId }
          : {
              ...slot.body,
              cl_name: fullName,
              cl_dob: birth.dmy,
              cl_sex: b.sex === 'male' ? '1' : '0',
              cl_phone: phone,
              cl_resident: resident ? 1 : 0,
              ...(iin ? { cl_iin: iin } : { cl_passport: passport }),
              cl_need_update: 0,
            };
        const created = (await tenant.client.post<RawCreated>('appointments', body)).Data;
        if (!created?.id) throw new GatewayError('UPSTREAM', 502, 'Клиника не подтвердила запись. Попробуйте ещё раз.', true);
        commitDemoWrite();

        // 5. Повторная сверка: карточка записи действительно с подтверждённым телефоном.
        const card = ((await tenant.client.get<RawPatient[]>('patients', { id: created.patient_id, limit: 1 })).Data ?? []).find(
          (p) => p.id === created.patient_id,
        );
        if (!card || normalizePhone(card.phone ?? '') !== phone) {
          await tenant.client.delete(`appointments/${created.id}`, { branch_id: slot.branchId, comment: 'Отменено шлюзом: телефон не совпал с карточкой' }).catch(() => undefined);
          throw identityMismatch();
        }

        // 6. Сессия — только после проверки.
        const identity = await resolveIdentity(registry, phone);
        if (!identity.patients.some((p) => p.tenantId === tenant.config.id && p.patientId === card.id)) {
          identity.patients.push({ tenantId: tenant.config.id, branchId: card.branch_id, patientId: card.id });
        }
        const session = await sessions.create(identity, ['patient'], 'patient', { authMethod: 'otp', demo: deps.demoMode && deps.demoPhones.has(phone) });
        store.set('usedTickets', ticketId, { exp: ticket.exp });

        // 7. Временный пароль — если своего ещё нет. В пилоте уходит в WhatsApp через канал клиники (здесь имитация);
        // на демо-стенде тестовым номерам возвращается в ответе, остальным никуда не уходит.
        let demoPassword: string | undefined;
        let passwordIssued = false;
        if (!getCredential(store, 'patient', phone)) {
          const temp = temporaryPassword();
          await setCredential(store, 'patient', phone, temp, now(), true);
          passwordIssued = true;
          if (deps.demoMode && deps.demoPhones.has(phone)) demoPassword = temp;
        }
        const res: GuestBookingResponse = {
          appointment: await freshAppointment(tenant, slot.branchId, slot.serviceIds, created),
          session,
          isNewPatient: !!created.is_new_patient,
          passwordIssued,
          ...(demoPassword ? { demoPassword } : {}),
        };
        // В журнал идемпотентности не кладём ни пароль, ни токены сессии: повтор получит новую сессию и ответ без пароля.
        const stored: StoredGuestResult = {
          appointment: res.appointment,
          isNewPatient: res.isNewPatient,
          passwordIssued,
          patient: { tenantId: tenant.config.id, branchId: card.branch_id, patientId: card.id },
          sid: (await sessions.fromAccessToken(session.accessToken)).sid,
        };
        run.finish(stored);
        return c.json(envelope(res, { source: 'live', tenantId: tenant.config.id, branchId: slot.branchId }));
      } catch (e) {
        run.abort();
        throw e;
      }
    });
  });

  /* ── Пациент ── */

  r.get('/patient/appointments', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const scope = c.req.query('scope') === 'past' ? 'past' : 'upcoming';
    const branchQ = c.req.query('branchId');
    const branchId = branchQ ? parseId(branchQ, 'филиал') : undefined;
    const out: Appointment[] = [];
    for (const rec of ownPatientRecords(s)) {
      const tenant = registry.get(rec.tenantId);
      if (!tenant) continue;
      for (const row of await journalOf(tenant, rec.patientId)) {
        if (branchId !== undefined && row.branch_id !== branchId) continue;
        out.push(await toAppointment(tenant, row));
      }
    }
    // Предстоящая — не отменена и ещё не закончилась (сравниваем дату и время по Алматы).
    const endMs = (a: Appointment) => Date.parse(`${a.day}T00:00:00Z`) + hhmmToSec(a.timeTo) * 1000 - ALMATY_OFFSET_MS;
    const upcoming = (a: Appointment) => a.status !== 'cancelled' && endMs(a) > now();
    const list = out.filter((a) => (scope === 'upcoming' ? upcoming(a) : !upcoming(a)));
    list.sort((a, b) => (`${a.day} ${a.timeFrom}` < `${b.day} ${b.timeFrom}` ? -1 : 1));
    if (scope === 'past') list.reverse();
    return c.json(envelope(list, { source: 'live' }));
  });

  r.post('/patient/appointments', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const b = (await c.req.json().catch(() => ({}))) as Partial<CreateAppointmentRequest>;
    const key = parseIdemKey(b.idempotencyKey);
    const slot = await slotBase(b as Required<CreateAppointmentRequest>);
    // Карточка — только из сессии, в том же подписчике, что и филиал. Запись по шагу плана — на карточку этого шага
    // (на одном телефоне бывает несколько карточек: члены семьи, дубли в МИС), а не на первую попавшуюся.
    let rec: PatientRecord | undefined;
    if (b.carePlanStepId !== undefined && b.carePlanStepId !== null) {
      const stepId = typeof b.carePlanStepId === 'string' && b.carePlanStepId.length <= 200 ? b.carePlanStepId : '';
      const step = stepId
        ? store.get<{ tenantId: string; patientId: number; status: string; match: { serviceId: number } | null; condition?: string; conditionKindByDoctor?: ConditionKind }>('care_steps', stepId)
        : undefined;
      rec = ownCareStepRecord(s, step);
      // Медицинское условие решает врач (решение 14.12): по шагу с таким условием запись закрыта, пока врач его не снял.
      // Проверка здесь, а не в интерфейсе: прямой запрос к API её тоже не обходит.
      if (step?.condition && (step.conditionKindByDoctor ?? classifyCondition(step.condition).kind) === 'clinical') {
        throw new GatewayError('CONFLICT', 409, 'Это назначение действует при условии, наступление которого подтверждает врач. Сообщите врачу из плана — запись откроется после его решения.');
      }
      if (rec.tenantId !== slot.tenant.config.id) throw badRequest('Шаг плана относится к другой клинике.');
      if (step?.match && !slot.serviceIds.includes(step.match.serviceId)) throw badRequest('Услуга не совпадает с шагом плана.');
    } else {
      rec = ownPatientRecords(s, { tenantId: slot.tenant.config.id })[0];
    }
    if (!rec) throw notFound('В этой клинике у вас пока нет карточки. Запишитесь как новый пациент.');
    const slotKey = `slot:${slot.tenant.config.id}:${rec.patientId}:${slot.body.branch_id}:${slot.body.master_id}:${slot.body.day}:${slot.body.time_from}`;
    return writeLock.run(slotKey, async () => {
      const run = idem('patient', s.phone, key);
      if (run.replay) return c.json(envelope(run.replay, { source: 'live' }));
      try {
        const existing = await sameActive(slot.tenant, rec.patientId, slot.body);
        if (existing) {
          const appointment = await toAppointment(slot.tenant, existing);
          run.finish(appointment);
          return c.json(envelope(appointment, { source: 'live', tenantId: slot.tenant.config.id, branchId: slot.branchId }));
        }
        const commitDemoWrite = demoWriteGuard(s.phone, s.sid);
        let created: RawCreated | undefined;
        try {
          created = (await slot.tenant.client.post<RawCreated>('appointments', { ...slot.body, cl_id: rec.patientId })).Data;
        } catch (e) {
          // MyDoc сам не даёт занять одно время дважды (блокировка на врача и день). Если время занял
          // этот же пациент через другой шлюз (облако и резервный работали одновременно), отдаём его запись.
          const mine = e instanceof MyDocError && e.kind === 'slot_taken' ? await sameActive(slot.tenant, rec.patientId, slot.body) : undefined;
          if (!mine) throw e;
          const appointment = await toAppointment(slot.tenant, mine);
          run.finish(appointment);
          return c.json(envelope(appointment, { source: 'live', tenantId: slot.tenant.config.id, branchId: slot.branchId }));
        }
        if (!created?.id || created.patient_id !== rec.patientId) throw new GatewayError('UPSTREAM', 502, 'Клиника не подтвердила запись. Проверьте список записей.', true);
        commitDemoWrite();
        rememberDemoOwn(s, created.id);
        const appointment = await freshAppointment(slot.tenant, slot.branchId, slot.serviceIds, created);
        run.finish(appointment);
        return c.json(envelope(appointment, { source: 'live', tenantId: slot.tenant.config.id, branchId: slot.branchId }));
      } catch (e) {
        run.abort();
        throw e;
      }
    });
  });

  r.patch('/patient/appointments/:id', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const id = parseId(c.req.param('id'), 'номер записи');
    const b = (await c.req.json().catch(() => ({}))) as Partial<RescheduleRequest>;
    const day = parseDay(b.day);
    const timeFrom = parseTime(b.timeFrom);
    const doctorId = parseId(b.doctorId, 'врач');
    const serviceIds = parseServiceIds(b.serviceIds);
    assertFuture(day, timeFrom, now());
    assertDemoOwn(s, id);
    // Сначала — что запись своя и её можно менять. Только потом — запрос в MyDoc.
    const { tenant, row } = await findOwn(s, id);
    assertChangeable(row);
    const commitDemoWrite = demoWriteGuard(s.phone, s.sid);
    await tenant.client.patch(`appointments/${id}`, { day, time_from: timeFrom, master_id: doctorId, service_ids: serviceIds.join(',') });
    commitDemoWrite();
    tenant.client.invalidate('journal');
    const fresh = (await journalOf(tenant, row.patient_id)).find((x) => x.id === id);
    return c.json(envelope(await toAppointment(tenant, fresh ?? row), { source: 'live', tenantId: tenant.config.id, branchId: row.branch_id }));
  });

  r.delete('/patient/appointments/:id', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const id = parseId(c.req.param('id'), 'номер записи');
    const note = cancelNote(c.req.query('reason'), c.req.query('comment'));
    assertDemoOwn(s, id);
    const { tenant, row } = await findOwn(s, id);
    assertChangeable(row);
    const commitDemoWrite = demoWriteGuard(s.phone, s.sid);
    // calling_res показывается в кабинете как «Результат звонка» (страница «Отменённые записи»).
    // Текст прямо говорит, что звонка не было, чтобы администратор не принял его за итог обзвона.
    await tenant.client.delete(`appointments/${id}`, { branch_id: row.branch_id, calling_res: note.callingRes, comment: note.comment });
    commitDemoWrite();
    tenant.client.invalidate('journal');
    const fresh = (await journalOf(tenant, row.patient_id)).find((x) => x.id === id);
    return c.json(envelope(await toAppointment(tenant, fresh ?? { ...row, rec_status: 0 }), { source: 'live', tenantId: tenant.config.id, branchId: row.branch_id }));
  });

  /**
   * Ближайшие окна для переноса или повторной записи: тот же врач и те же услуги,
   * по два начала на день (утро и позже), чтобы был выбор дней. С otherDoctors=1 —
   * ещё по одному ближайшему окну у других врачей на ту же услугу.
   * Работает и для отменённой записи: после отмены пациенту сразу предлагаем вернуться.
   * Запросов к MyDoc немного: не больше maxDays дней на врача и не больше трёх других врачей.
   */
  const nearestStarts = async (
    tenant: Tenant,
    branchId: number,
    doctorId: number,
    serviceIds: number[],
    limit: number,
    maxDays: number,
    budget: AltBudget,
  ): Promise<Array<{ day: ISODate; timeFrom: HHMM; durationMin: number | null }>> => {
    const out: Array<{ day: ISODate; timeFrom: HHMM; durationMin: number | null }> = [];
    let date: string | undefined = todayAlmaty(now());
    const seen = new Set<string>();
    for (let i = 0; i < maxDays && date && out.length < limit; i++) {
      if (!budget.take()) break;
      seen.add(date);
      const raw: RawAvailability | null = (
        await tenant.client.get<RawAvailability>(
          'bookingavailability',
          { branch_id: branchId, service_ids: serviceIds.join(','), staff_id: doctorId, datetime: date },
          TTL.slots,
        )
      ).Data;
      if (!raw) break;
      const day = sliceWindows(raw, raw.min_duration ?? 0, { nowMs: now() });
      if (day.date && day.starts.length > 0) {
        const first = day.starts[0];
        const later = day.starts.find((t) => hhmmToSec(t) >= hhmmToSec(first) + 3 * 3600) ?? day.starts[1];
        for (const t of [first, later]) {
          if (t && out.length < limit) out.push({ day: day.date as ISODate, timeFrom: t, durationMin: day.durationMin });
        }
      }
      const from: string = raw.date ?? date;
      date = (raw.available_dates ?? []).find((d: string) => d > from && !seen.has(d));
    }
    return out;
  };

  r.get('/patient/appointments/:id/alternatives', sessions.require('patient'), async (c) => {
    const s = sessionOf(c);
    const id = parseId(c.req.param('id'), 'номер записи');
    const limit = Math.min(Math.max(Math.trunc(Number(c.req.query('limit'))) || 6, 1), 12);
    const withOthers = c.req.query('otherDoctors') === '1';
    const { tenant, row } = await findOwn(s, id);
    // Услуги, снятые с записи (detail_status = 0), не переносим. Если снято всё (так может выглядеть отменённая запись) — берём все.
    const details = row.details ?? [];
    const active = details.filter((d) => d.detail_status !== 0);
    const serviceIds = [...new Set((active.length > 0 ? active : details).map((d) => d.service_id))];
    if (serviceIds.length === 0) throw new GatewayError('CONFLICT', 409, 'В записи нет услуг. Выберите услугу заново.');
    const names = await new Catalog(tenant).resolvers();
    const toSuggestion = (doctorId: number, doctorName: string, x: { day: ISODate; timeFrom: HHMM; durationMin: number | null }): SlotSuggestion => ({
      tenantId: tenant.config.id,
      branchId: row.branch_id,
      doctorId,
      doctorName,
      serviceIds,
      day: x.day,
      timeFrom: x.timeFrom,
      durationMin: x.durationMin,
      sameDoctor: doctorId === row.master_id,
    });
    // В проде лимит MyDoc — 1 запрос в 2 с на клинику, очередь общая: ограничиваем и число запросов, и время.
    const budget = altBudget(withOthers ? 9 : 4, 8000);
    const same = await nearestStarts(tenant, row.branch_id, row.master_id, serviceIds, limit, 4, budget);
    const res: AlternativesResponse = {
      appointmentId: id,
      suggestions: same.map((x) => toSuggestion(row.master_id, names.doctorName(row.master_id), x)),
      otherDoctors: [],
    };
    if (withOthers && budget.take()) {
      const staff = (
        await tenant.client.get<RawBookingStaff[]>('bookingstaff', { branch_id: row.branch_id, service_ids: serviceIds.join(',') }, TTL.booking)
      ).Data ?? [];
      for (const d of staff.map(mapDoctor).filter((d) => d.id !== row.master_id).slice(0, 3)) {
        try {
          const [first] = await nearestStarts(tenant, row.branch_id, d.id, serviceIds, 1, 2, budget);
          if (first) res.otherDoctors.push(toSuggestion(d.id, d.fullName, first));
        } catch {
          // Сбой по одному врачу не отменяет уже найденные окна.
          res.partial = true;
        }
      }
      res.otherDoctors.sort((a, b) => (`${a.day} ${a.timeFrom}` < `${b.day} ${b.timeFrom}` ? -1 : 1));
    }
    if (budget.exhausted) res.partial = true;
    return c.json(envelope(res, { source: 'live', tenantId: tenant.config.id, branchId: row.branch_id }));
  });

  return r;
}

interface AltBudget {
  take(): boolean;
  readonly exhausted: boolean;
}

/** Бюджет маршрута альтернатив: не больше maxRequests запросов к MyDoc и не дольше maxMs (реальное время). */
export function altBudget(maxRequests: number, maxMs: number, clock: () => number = Date.now): AltBudget {
  const deadline = clock() + maxMs;
  let left = maxRequests;
  let exhausted = false;
  return {
    take() {
      if (left <= 0 || clock() >= deadline) {
        exhausted = true;
        return false;
      }
      left--;
      return true;
    },
    get exhausted() {
      return exhausted;
    },
  };
}
