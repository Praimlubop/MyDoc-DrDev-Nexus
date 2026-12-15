/**
 * Сессии пользователей приложения.
 * - access-токен: 15 минут, подписан HMAC, содержит только sid и срок;
 * - refresh-токен: 30 дней, хранится хешем, меняется при каждом обновлении;
 *   повторное использование старого refresh-токена отзывает сессию (признак кражи);
 * - права (какие пациенты и филиалы доступны) хранятся на сервере в сессии, а не в токене.
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { Role, Session } from '../../../contracts/api.ts';
import { hmac, randomToken, signToken, verifyToken } from './crypto.ts';
import { GatewayError, notFound } from './http.ts';
import type { DoctorRecord, Identity, PatientRecord } from './identity.ts';
import type { Store } from './store.ts';

export const ACCESS_TTL_MS = 15 * 60_000;
export const REFRESH_TTL_MS = 30 * 24 * 3600_000;

export interface SessionRecord {
  sid: string;
  phone: string;
  roles: Role[];
  activeRole: Role;
  patients: PatientRecord[];
  doctors: DoctorRecord[];
  refreshHash: string;
  prevRefreshHash?: string;
  refreshExpiresAt: number;
  createdAt: number;
  /** Чем подтверждён вход. Вход — функция шлюза (source: local), не MyDoc. */
  authMethod: 'password' | 'otp' | 'demo';
  /** Вход по демо-доступу тестового стенда (общий пароль или код в ответе). */
  demo: boolean;
  /** Демо-вход пациента из экрана Nexus: какой демонстрационный случай показывать (у каждого эксперта свой). */
  demoCase?: string;
  /** Только у роли manager: клиника руководителя из секрета MANAGER_ACCOUNTS. Из запроса не берётся. */
  managerTenantId?: string;
}

export interface SessionMeta {
  authMethod: 'password' | 'otp' | 'demo';
  demo: boolean;
  demoCase?: string;
  managerTenantId?: string;
}

export interface SessionDeps {
  store: Store;
  secret: string;
  now?: () => number;
}

export type AuthVars = { Variables: { session: SessionRecord } };

const COL = 'sessions';

export const unauthenticated = (msg = 'Войдите снова.') => new GatewayError('UNAUTHENTICATED', 401, msg);

export class Sessions {
  private readonly now: () => number;
  constructor(private readonly deps: SessionDeps) {
    this.now = deps.now ?? Date.now;
  }

  private async issueTokens(rec: SessionRecord): Promise<Session> {
    const refreshToken = `${rec.sid}.${randomToken(32)}`;
    rec.prevRefreshHash = rec.refreshHash || undefined;
    rec.refreshHash = await hmac(this.deps.secret, refreshToken);
    rec.refreshExpiresAt = this.now() + REFRESH_TTL_MS;
    this.deps.store.set(COL, rec.sid, rec);
    const accessExpiresAt = this.now() + ACCESS_TTL_MS;
    const accessToken = await signToken(this.deps.secret, { sid: rec.sid, exp: accessExpiresAt, t: 'a' });
    return { accessToken, refreshToken, accessExpiresAt, roles: rec.roles, activeRole: rec.activeRole };
  }

  /** Новая сессия. roles — только те роли, которые пользователь подтвердил этим входом. */
  async create(identity: Identity, roles: Role[], activeRole: Role, meta: SessionMeta): Promise<Session> {
    const rec: SessionRecord = {
      sid: randomToken(16),
      phone: identity.phone,
      roles,
      activeRole,
      patients: roles.includes('patient') ? identity.patients : [],
      doctors: roles.includes('doctor') ? identity.doctors : [],
      refreshHash: '',
      refreshExpiresAt: 0,
      createdAt: this.now(),
      authMethod: meta.authMethod,
      demo: meta.demo,
      ...(meta.demoCase ? { demoCase: meta.demoCase } : {}),
      ...(roles.includes('manager') && meta.managerTenantId ? { managerTenantId: meta.managerTenantId } : {}),
    };
    return this.issueTokens(rec);
  }

  async refresh(refreshToken: string): Promise<Session> {
    const sid = refreshToken.split('.')[0];
    const rec = sid ? this.deps.store.get<SessionRecord>(COL, sid) : undefined;
    if (!rec || rec.refreshExpiresAt < this.now()) throw unauthenticated();
    const h = await hmac(this.deps.secret, refreshToken);
    if (h === rec.prevRefreshHash) {
      // Старый токен пришёл повторно: возможно, его украли. Закрываем сессию.
      this.deps.store.delete(COL, sid);
      throw unauthenticated();
    }
    if (h !== rec.refreshHash) throw unauthenticated();
    return this.issueTokens(rec);
  }

  async switchRole(rec: SessionRecord, role: Role): Promise<Session> {
    if (!rec.roles.includes(role)) {
      throw new GatewayError('FORBIDDEN', 403, role === 'doctor' ? 'Войдите как врач.' : 'Войдите как пациент.');
    }
    rec.activeRole = role;
    return this.issueTokens(rec);
  }

  /** Добавить пациента в сессию после первой записи (новая карточка в MyDoc). */
  addPatient(rec: SessionRecord, p: PatientRecord) {
    if (!rec.patients.some((x) => x.tenantId === p.tenantId && x.patientId === p.patientId)) rec.patients.push(p);
    if (!rec.roles.includes('patient')) rec.roles.push('patient');
    this.deps.store.set(COL, rec.sid, rec);
  }

  revoke(sid: string) {
    this.deps.store.delete(COL, sid);
  }

  /** Сессия ещё действует (не закрыта выходом, сменой пароля или сроком). */
  isAlive(sid: unknown): boolean {
    const r = typeof sid === 'string' ? this.deps.store.get<SessionRecord>(COL, sid) : undefined;
    return !!r && r.refreshExpiresAt > this.now();
  }

  /** Закрыть остальные сессии номера (после смены пароля). */
  revokeOthers(phone: string, keepSid: string) {
    for (const r of this.deps.store.values<SessionRecord>(COL)) if (r.phone === phone && r.sid !== keepSid) this.deps.store.delete(COL, r.sid);
  }

  async fromAccessToken(token: string): Promise<SessionRecord> {
    const p = await verifyToken<{ sid: string; exp: number; t: string }>(this.deps.secret, token);
    if (!p || p.t !== 'a' || p.exp < this.now()) throw unauthenticated('Сессия истекла. Войдите снова.');
    const rec = this.deps.store.get<SessionRecord>(COL, p.sid);
    if (!rec) throw unauthenticated();
    return rec;
  }

  /** Middleware: требует сессию; при указании роли — активную роль. */
  require(role?: Role): MiddlewareHandler<AuthVars> {
    return async (c, next) => {
      const header = c.req.header('Authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!token) throw unauthenticated();
      const rec = await this.fromAccessToken(token);
      if (role && rec.activeRole !== role) {
        // Руководитель не видит существование врачебных и пациентских разделов, а они — раздела руководителя: 404, как у несуществующего.
        if (rec.activeRole === 'manager' || role === 'manager') throw notFound('Раздел не найден.');
        throw new GatewayError('FORBIDDEN', 403, 'Переключите роль, чтобы открыть этот раздел.');
      }
      c.set('session', rec);
      await next();
    };
  }
}

export function sessionOf(c: Context<AuthVars>): SessionRecord {
  return c.get('session');
}
