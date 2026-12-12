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

/** Номера тестовых аккаунтов из DEMO_PHONES: «77001112233, +7 700 111 22 44». */
export function parsePhoneList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? '')
      .split(/[,;\n]/)
      .map((x) => x.replace(/\D/g, ''))
      .filter((x) => /^7\d{10}$/.test(x)),
  );
}
