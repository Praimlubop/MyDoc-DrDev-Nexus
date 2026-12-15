/**
 * Вход. В API MyDoc методов входа нет («будет реализован позже» — ответ менторов),
 * поэтому вход реализован в шлюзе (source: local), доставка кода в WhatsApp — имитация (mock).
 *
 * Правила:
 *  - вход по паролю даёт только ту роль, под которой вошли;
 *  - вход по коду подтверждает владение телефоном и даёт все роли этого телефона;
 *  - ответы не раскрывают, существует ли номер в клинике;
 *  - 5 неудачных попыток → блокировка номера на 5 минут; код живёт 5 минут, 5 попыток;
 *  - демо-доступ (общий пароль, код в ответе) работает только в демо-режиме и только для номеров
 *    из явного списка тестовых аккаунтов DEMO_PHONES. Остальные номера входят только своим паролем
 *    или кодом, который в демо-режиме никуда не уходит;
 *  - учётные записи заказчика (общие тестовые аккаунты стенда MyDoc) входят паролем, выданным заказчиком.
 *    Шлюз хранит только хеш PBKDF2 из секрета PRESET_ACCOUNTS; сам пароль нигде не записан и не меняется.
 */
import { Hono } from 'hono';
import type {
  MeResponse,
  OtpRequest,
  OtpRequestResponse,
  OtpVerifyRequest,
  PasswordLoginRequest,
  Role,
  SetPasswordRequest,
} from '../../../contracts/api.ts';
import { burnHash, getCredential, passwordProblem, setCredential, verifyCredential, type ManagerAccount } from '../core/credentials.ts';
import { checkPassword, hashCode, randomDigits, randomToken, safeEqual, signToken } from '../core/crypto.ts';
import { GatewayError, badRequest, envelope } from '../core/http.ts';
import { doctorProfile, patientProfile, resolveIdentity, type Identity } from '../core/identity.ts';
import { sessionOf, unauthenticated, type AuthVars, type Sessions } from '../core/session.ts';
import { LOCAL_PROTOCOLS, type LocalProtocol } from './protocols.ts';
import type { Store } from '../core/store.ts';
import type { TenantRegistry } from '../core/tenants.ts';
import { normalizePhone } from '../mydoc/mappers.ts';
import { DEMO_CASE_ID } from '../care/demo-case.ts';
import { KeyedLock } from '../core/lock.ts';

export interface AuthDeps {
  registry: TenantRegistry;
  store: Store;
  sessions: Sessions;
  secret: string;
  /** Демо-стенд: код возвращается в ответе, работает общий демо-пароль. В пилоте false. */
  demoMode: boolean;
  demoPassword?: string;
  /** Тестовые аккаунты, которым разрешён демо-доступ. Пустой список — демо-доступ выключен. */
  demoPhones: ReadonlySet<string>;
  /** Аккаунты кнопок быстрого демо-входа. Каждый обязан быть в demoPhones. */
  demoAccounts?: Partial<Record<Role, string>>;
  /** false — быстрый вход скрыт: /auth/demo работает только для демонстрационного случая Nexus (вход врача, затем «как пациент»). */
  quickLogin?: boolean;
  /** Общие тестовые аккаунты заказчика: `роль:телефон` → хеш пароля. Пароль у них не меняется. */
  presetAccounts?: ReadonlyMap<string, string>;
  /** Руководители клиник из секрета MANAGER_ACCOUNTS: телефон → хеш пароля и клиника. Только тестовый стенд. */
  managerAccounts?: ReadonlyMap<string, ManagerAccount>;
  now?: () => number;
}

const LOCK = { maxFails: 5, lockMs: 5 * 60_000 };
/** Сколько после входа по коду можно задать пароль без текущего. */
const FRESH_OTP_MS = 15 * 60_000;
const OTP = { ttlMs: 5 * 60_000, maxAttempts: 5, maxPerWindow: 3, windowMs: 10 * 60_000 };
/**
 * Тестовые номера стенда: код никуда не отправляется (возвращается в ответе), а номер общий для всех экспертов.
 * Окно в 3 кода заблокировало бы вход остальным, поэтому лимит выше — он защищает только хранилище от засорения.
 */
const DEMO_OTP_PER_WINDOW = 60;
export const BOOKING_TICKET_TTL_MS = 20 * 60_000;

interface Attempts { fails: number; lockedUntil: number; at?: number }
interface OtpRecord { id: string; phone: string; role: Role; purpose: 'login' | 'booking'; hash: string; expiresAt: number; attempts: number }
interface OtpWindow { sent: number[] }

const tooMany = () => new GatewayError('RATE_LIMITED', 429, 'Слишком много попыток. Попробуйте через 5 минут.');
const wrongLogin = () => unauthenticated('Неверный телефон или пароль.');

function parsePhone(raw: unknown): string {
  const phone = normalizePhone(String(raw ?? ''));
  if (!/^7\d{10}$/.test(phone)) throw badRequest('Введите номер телефона в формате +7 XXX XXX XX XX.');
  return phone;
}

function parseRole(raw: unknown): Role {
  if (raw !== 'patient' && raw !== 'doctor') throw badRequest('Выберите роль: пациент или врач.');
  return raw;
}

/** Вход по паролю: к пациенту и врачу добавляется руководитель. По коду и демо-входом руководитель не входит. */
function parseLoginRole(raw: unknown): Role {
  if (raw === 'manager') return raw;
  return parseRole(raw);
}

export function rolesOf(identity: Identity): Role[] {
  const roles: Role[] = [];
  if (identity.patients.length) roles.push('patient');
  if (identity.doctors.length) roles.push('doctor');
  return roles;
}

export function authRoutes(deps: AuthDeps) {
  const r = new Hono<AuthVars>();
  const now = deps.now ?? Date.now;
  const { store, sessions } = deps;
  const isDemoPhone = (phone: string) => deps.demoMode && deps.demoPhones.has(phone);
  const presetHash = (role: Role, phone: string) => deps.presetAccounts?.get(`${role}:${phone}`);
  const isPreset = (role: Role, phone: string) => !!presetHash(role, phone);
  /** Попытки одного номера проверяются по очереди: иначе параллельные запросы проходят проверку блокировки до записи первой неудачи. */
  const attemptLock = new KeyedLock();

  const checkLock = (key: string) => {
    const a = store.get<Attempts>('attempts', key);
    if (a && a.lockedUntil > now()) throw tooMany();
  };
  const fail = (key: string) => {
    const a = store.get<Attempts>('attempts', key) ?? { fails: 0, lockedUntil: 0 };
    a.fails += 1;
    a.at = now();
    if (a.fails >= LOCK.maxFails) {
      a.fails = 0;
      a.lockedUntil = now() + LOCK.lockMs;
    }
    store.set('attempts', key, a);
  };
  const success = (key: string) => store.delete('attempts', key);

  r.post('/auth/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<PasswordLoginRequest>;
    const role = parseLoginRole(body.role);
    const phone = parsePhone(body.phone);
    const password = String(body.password ?? '');
    if (!password) throw badRequest('Введите пароль.');
    const key = `login:${role}:${phone}`;
    return attemptLock.run(key, async () => {
      if (role === 'manager') {
        // Финансовая аналитика: блокировка действует и на верный пароль (в отличие от общих аккаунтов пациента и врача).
        checkLock(key);
        const account = deps.managerAccounts?.get(phone);
        const okPassword = account ? await checkPassword(password, account.hash) : (await burnHash(password), false);
        if (!account || !okPassword) {
          fail(key);
          throw wrongLogin();
        }
        // Номер руководителя не должен принадлежать врачу или пациенту MyDoc: врач с тем же номером руководителем не становится.
        const identity = await resolveIdentity(deps.registry, phone);
        if (identity.patients.length > 0 || identity.doctors.length > 0) throw wrongLogin();
        success(key);
        const session = await sessions.create({ phone, patients: [], doctors: [] }, ['manager'], 'manager', { authMethod: 'password', demo: false, managerTenantId: account.tenantId });
        return c.json(envelope(session, { source: 'local' }));
      }
      // Аккаунт заказчика: пароль выдан всем финалистам и жюри, перебирать нечего. Верный пароль входит даже
      // при блокировке номера, иначе чужие опечатки закрыли бы вход остальным. Неверный — обычный счётчик попыток.
      const preset = presetHash(role, phone);
      if (preset) {
        const okPreset = await checkPassword(password, preset);
        if (!okPreset) {
          checkLock(key);
          fail(key);
          throw wrongLogin();
        }
        const identity = await resolveIdentity(deps.registry, phone);
        const has = role === 'patient' ? identity.patients.length > 0 : identity.doctors.length > 0;
        if (!has) throw wrongLogin();
        const session = await sessions.create(identity, [role], role, { authMethod: 'password', demo: false });
        return c.json(envelope(session, { source: 'local' }));
      }
      // Общий тестовый аккаунт: демо-пароль опубликован для экспертов, перебирать нечего, а свой пароль на таком
      // номере задать нельзя. Поэтому чужие неудачные попытки не должны блокировать вход с верным демо-паролем.
      const demoBypass = isDemoPhone(phone) && !!deps.demoPassword && safeEqual(password, deps.demoPassword);
      if (!demoBypass) checkLock(key);

      const identity = await resolveIdentity(deps.registry, phone);
      const exists = role === 'patient' ? identity.patients.length > 0 : identity.doctors.length > 0;
      let ok = false;
      let demo = false;
      const cred = exists ? getCredential(store, role, phone) : undefined;
      // Хеш считаем всегда: по времени ответа не должно быть видно, есть ли у номера пароль.
      if (cred) ok = await verifyCredential(store, role, phone, password);
      else await burnHash(password);
      // Демо-пароль тестового аккаунта работает, пока у номера нет своего пароля. Временный пароль после записи
      // выдан автоматически, а не выбран человеком, — он демо-доступ не закрывает.
      if (exists && !ok && (!cred || cred.temporary) && isDemoPhone(phone) && deps.demoPassword) ok = demo = safeEqual(password, deps.demoPassword);
      if (!ok) {
        fail(key);
        throw wrongLogin();
      }
      success(key);
      const session = await sessions.create(identity, [role], role, { authMethod: 'password', demo });
      return c.json(envelope(session, { source: 'local' }));
    });
  });

  // Быстрый демо-вход для жюри: без телефона и пароля, только в назначенные тестовые аккаунты стенда.
  r.post('/auth/demo', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { role?: unknown; demoCase?: unknown };
    const role = parseRole(body.role);
    // Чужой или выдуманный id ничего не даёт: случай берётся, только если он есть у демо-пациента.
    let demoCase = role === 'patient' && typeof body.demoCase === 'string' && DEMO_CASE_ID.test(body.demoCase) ? body.demoCase : undefined;
    const phone = deps.demoAccounts?.[role];
    if (!phone || !isDemoPhone(phone)) throw new GatewayError('NOT_FOUND', 404, 'Демо-вход выключен.');
    if (deps.quickLogin === false && !demoCase) throw new GatewayError('NOT_FOUND', 404, 'Быстрый вход выключен. Войдите по телефону и паролю.');
    const identity = await resolveIdentity(deps.registry, phone);
    const has = role === 'patient' ? identity.patients.length > 0 : identity.doctors.length > 0;
    if (!has) throw new GatewayError('NOT_FOUND', 404, 'Демо-аккаунт не найден на тестовом стенде.');
    // Случай принимается, только если такой синтетический протокол действительно создан у этого демо-пациента.
    // Иначе при выключенном быстром входе выдуманный id открывал бы «специальный вход».
    if (demoCase && !store.values<LocalProtocol>(LOCAL_PROTOCOLS).some((p) => p.id === demoCase && identity.patients.some((x) => x.tenantId === p.tenantId && x.patientId === p.patientId))) {
      if (deps.quickLogin === false) throw new GatewayError('NOT_FOUND', 404, 'Быстрый вход выключен. Войдите по телефону и паролю.');
      demoCase = undefined;
    }
    const session = await sessions.create(identity, [role], role, { authMethod: 'demo', demo: true, demoCase });
    return c.json(envelope(session, { source: 'local' }));
  });

  r.post('/auth/otp', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<OtpRequest>;
    const role = parseRole(body.role ?? 'patient');
    const phone = parsePhone(body.phone);
    const purpose = body.purpose === 'booking' ? 'booking' : 'login';

    const win = store.get<OtpWindow>('otpWindow', phone) ?? { sent: [] };
    win.sent = win.sent.filter((t) => t > now() - OTP.windowMs);
    if (win.sent.length >= (isDemoPhone(phone) ? DEMO_OTP_PER_WINDOW : OTP.maxPerWindow)) throw tooMany();
    win.sent.push(now());
    store.set('otpWindow', phone, win);

    const id = randomToken(12);
    const code = randomDigits(6);
    const rec: OtpRecord = { id, phone, role, purpose, hash: await hashCode(deps.secret, code, id), expiresAt: now() + OTP.ttlMs, attempts: 0 };
    store.set('otp', id, rec);
    // В пилоте здесь отправка через WhatsApp-канал MyDoc (Green API). На демо-стенде код возвращается
    // в ответе только тестовым аккаунтам; для любого другого номера он никуда не уходит.
    const data: OtpRequestResponse = { otpId: id, expiresInSec: OTP.ttlMs / 1000, channel: 'whatsapp', ...(isDemoPhone(phone) ? { demoCode: code } : {}) };
    return c.json(envelope(data, { source: 'mock' }));
  });

  r.post('/auth/otp/verify', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<OtpVerifyRequest>;
    const otpId = String(body.otpId ?? '');
    return attemptLock.run(`otp:${otpId}`, async () => {
      const rec = store.get<OtpRecord>('otp', otpId);
      const wrongCode = () => new GatewayError('VALIDATION', 400, 'Неверный или устаревший код. Запросите новый.');
      if (!rec || rec.expiresAt < now()) throw wrongCode();
      if (rec.attempts >= OTP.maxAttempts) {
        store.delete('otp', rec.id);
        throw tooMany();
      }
      const ok = safeEqual(await hashCode(deps.secret, String(body.code ?? '').trim(), rec.id), rec.hash);
      if (!ok) {
        rec.attempts += 1;
        store.set('otp', rec.id, rec);
        throw wrongCode();
      }
      store.delete('otp', rec.id);

      if (rec.purpose === 'booking') {
        // Билет подтверждает владение телефоном для записи без регистрации.
        const bookingTicket = await signToken(deps.secret, { phone: rec.phone, t: 'booking', exp: now() + BOOKING_TICKET_TTL_MS });
        return c.json(envelope({ bookingTicket }, { source: 'local' }));
      }
      const identity = await resolveIdentity(deps.registry, rec.phone);
      const roles = rolesOf(identity);
      if (roles.length === 0) throw unauthenticated('Этот номер не найден в клиниках. Запишитесь на приём — личный кабинет появится автоматически.');
      const active = roles.includes(rec.role) ? rec.role : roles[0];
      const session = await sessions.create(identity, roles, active, { authMethod: 'otp', demo: isDemoPhone(rec.phone) });
      return c.json(envelope(session, { source: 'local' }));
    });
  });

  /**
   * Задать или сменить пароль активной роли. Без текущего пароля — только в первые 15 минут после входа по коду
   * из WhatsApp (телефон подтверждён только что): так работают и первый пароль, и «Забыли пароль».
   * Демо-вход без подтверждения телефона пароль не меняет. После смены остальные сессии этого номера закрываются.
   */
  r.post('/auth/password', sessions.require(), async (c) => {
    const s = sessionOf(c);
    const body = (await c.req.json().catch(() => ({}))) as Partial<SetPasswordRequest>;
    const next = String(body.newPassword ?? '');
    const problem = passwordProblem(next, s.phone);
    if (problem) throw badRequest(problem);
    // Тестовые аккаунты общие для всех экспертов: код к ним приходит прямо в ответе, значит телефон ничем не подтверждён.
    // Свой пароль на них задать нельзя — иначе любой посетитель закроет остальным вход и сессии.
    if (s.activeRole === 'manager') throw new GatewayError('FORBIDDEN', 403, 'Пароль руководителя задаётся секретом шлюза и не меняется в приложении.');
    if (isPreset(s.activeRole, s.phone)) throw new GatewayError('FORBIDDEN', 403, 'Это общий тестовый аккаунт заказчика: его пароль не меняется.');
    if (s.authMethod === 'demo' || s.demo || isDemoPhone(s.phone)) throw new GatewayError('FORBIDDEN', 403, 'У тестового аккаунта пароль не меняется.');
    const role = s.activeRole;
    const key = `password:${role}:${s.phone}`;
    return attemptLock.run(key, async () => {
      checkLock(key);
      const freshOtp = s.authMethod === 'otp' && now() - s.createdAt <= FRESH_OTP_MS;
      if (!freshOtp) {
        const current = String(body.currentPassword ?? '');
        const cred = getCredential(store, role, s.phone);
        const okCurrent = !!current && (cred ? await verifyCredential(store, role, s.phone, current) : isDemoPhone(s.phone) && !!deps.demoPassword && safeEqual(current, deps.demoPassword));
        if (!okCurrent) {
          fail(key);
          throw new GatewayError('VALIDATION', 400, s.authMethod === 'otp' ? 'Введите текущий пароль или войдите по коду ещё раз.' : 'Неверный текущий пароль.');
        }
      }
      success(key);
      await setCredential(store, role, s.phone, next, now());
      sessions.revokeOthers(s.phone, s.sid);
      return c.json(envelope({ ok: true }, { source: 'local' }));
    });
  });

  r.post('/auth/refresh', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { refreshToken?: string };
    if (!body.refreshToken) throw unauthenticated();
    return c.json(envelope(await sessions.refresh(body.refreshToken), { source: 'local' }));
  });

  r.post('/auth/logout', sessions.require(), async (c) => {
    sessions.revoke(sessionOf(c).sid);
    return c.json(envelope({ ok: true }, { source: 'local' }));
  });

  r.post('/auth/role', sessions.require(), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { role?: unknown };
    const session = await sessions.switchRole(sessionOf(c), parseRole(body.role));
    return c.json(envelope(session, { source: 'local' }));
  });

  r.get('/me', sessions.require(), async (c) => {
    const s = sessionOf(c);
    const me: MeResponse = {
      roles: s.roles,
      activeRole: s.activeRole,
      patient: s.roles.includes('patient') ? await patientProfile(deps.registry, s.phone) : undefined,
      doctor: s.roles.includes('doctor') ? await doctorProfile(deps.registry, s.doctors) : undefined,
      manager: s.roles.includes('manager') && s.managerTenantId ? { tenantId: s.managerTenantId, clinicName: deps.registry.get(s.managerTenantId)?.config.name ?? '' } : undefined,
      auth: { provider: 'gateway', method: s.authMethod, demo: s.demo, sharedAccount: isPreset(s.activeRole, s.phone) || undefined, hasPassword: s.activeRole === 'manager' || isPreset(s.activeRole, s.phone) || (() => { const cred = getCredential(store, s.activeRole, s.phone); return !!cred && !cred.temporary; })() },
    };
    return c.json(envelope(me, { source: 'live' }));
  });

  return r;
}
