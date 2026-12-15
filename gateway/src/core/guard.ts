/**
 * Защита публичного шлюза: ограничение частоты запросов по IP.
 * Хранилище в памяти процесса: для демо и одного экземпляра шлюза этого достаточно;
 * при нескольких экземплярах счётчики переносятся в общее хранилище (KV/Redis).
 */
import type { Context, MiddlewareHandler } from 'hono';
import { GatewayError } from './http.ts';

/**
 * IP клиента. Заголовки прокси учитываются только при TRUST_PROXY, иначе их можно подделать.
 * TRUST_PROXY=cloudflare — только CF-Connecting-IP: его ставит Cloudflare, а X-Forwarded-For клиент может прислать сам.
 */
export function clientIp(c: Context, trustProxy: TrustProxy): string {
  if (trustProxy === 'cloudflare') return c.req.header('cf-connecting-ip') ?? 'unknown';
  if (trustProxy) {
    const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    const real = xff || c.req.header('cf-connecting-ip') || c.req.header('x-real-ip');
    if (real) return real;
  }
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress ?? 'local';
}

export type TrustProxy = boolean | 'cloudflare';

export interface RateLimitOptions {
  name: string;
  max: number;
  windowMs: number;
  trustProxy: TrustProxy;
  now?: () => number;
}

export function rateLimit(o: RateLimitOptions): MiddlewareHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const now = o.now ?? Date.now;
  return async (c, next) => {
    const t = now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
    const key = clientIp(c, o.trustProxy);
    const h = hits.get(key);
    if (!h || h.resetAt <= t) hits.set(key, { count: 1, resetAt: t + o.windowMs });
    else if (++h.count > o.max) {
      c.header('Retry-After', String(Math.ceil((h.resetAt - t) / 1000)));
      throw new GatewayError('RATE_LIMITED', 429, 'Слишком много запросов. Подождите минуту.', true);
    }
    await next();
  };
}

/** Счётчик окна: hit(key) возвращает число секунд до сброса, если лимит превышен, иначе null. */
export function windowCounter(max: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (key: string): number | null => {
    const t = now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.resetAt <= t) {
      hits.set(key, { count: 1, resetAt: t + windowMs });
      return null;
    }
    return ++h.count > max ? Math.ceil((h.resetAt - t) / 1000) : null;
  };
}

export interface SessionRateLimitOptions {
  /** Без входа: на IP, как раньше. */
  anonPerIp: number;
  /** С подтверждённой сессией: на сессию (один эксперт). */
  perSession: number;
  /** С подтверждённой сессией: общий потолок на IP (жюри в одной Wi-Fi-сети выходит с одного адреса). */
  sessionsPerIp: number;
  windowMs: number;
  trustProxy: TrustProxy;
  now?: () => number;
  /** Возвращает id сессии, только если токен подписан шлюзом, не истёк и сессия жива. Иначе null. */
  sessionId: (token: string) => Promise<string | null>;
}

/**
 * Лимит частоты по сессиям. Подделанный или истёкший токен считается анонимным и идёт в лимит IP,
 * поэтому случайными токенами лимит не обойти. Новые сессии ограничены отдельным лимитом входа (/auth/*).
 */
export function sessionRateLimit(o: SessionRateLimitOptions): MiddlewareHandler {
  const now = o.now ?? Date.now;
  const anon = windowCounter(o.anonPerIp, o.windowMs, now);
  const perSession = windowCounter(o.perSession, o.windowMs, now);
  const sessionsIp = windowCounter(o.sessionsPerIp, o.windowMs, now);
  const reject = (c: Context, retry: number) => {
    c.header('Retry-After', String(retry));
    throw new GatewayError('RATE_LIMITED', 429, 'Слишком много запросов. Подождите минуту.', true);
  };
  return async (c, next) => {
    const ip = clientIp(c, o.trustProxy);
    const header = c.req.header('Authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const sid = token ? await o.sessionId(token).catch(() => null) : null;
    if (!sid) {
      const r = anon(ip);
      if (r !== null) reject(c, r);
    } else {
      const r = perSession(sid) ?? sessionsIp(ip);
      if (r !== null) reject(c, r);
    }
    await next();
  };
}

/** Номера тестовых аккаунтов из DEMO_PHONES: «77001112233, +7 700 111 22 44». */
export function parsePhoneList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? '')
      .split(/[,;\n]/)
      .map((x) => x.replace(/\D/g, ''))
      .filter((x) => /^7\d{10}$/.test(x)),
  );
}
