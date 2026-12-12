/** Криптография на WebCrypto: работает одинаково в Node 22+ и edge-средах. */

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** Шестизначный код без смещения распределения. */
export function randomDigits(n = 6): string {
  let out = '';
  while (out.length < n) {
    const [x] = crypto.getRandomValues(new Uint8Array(1));
    if (x < 250) out += String(x % 10);
  }
  return out;
}

/** Сравнение строк за постоянное время. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function hmacKey(secret: string) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function hmac(secret: string, data: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data));
  return b64url(new Uint8Array(sig));
}

/** Компактный подписанный токен: base64url(JSON).подпись. Аналог JWT HS256 без зависимостей. */
export async function signToken(secret: string, payload: Record<string, unknown>): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return `${body}.${await hmac(secret, body)}`;
}

export async function verifyToken<T>(secret: string, token: string): Promise<T | null> {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  if (!safeEqual(sig, await hmac(secret, body))) return null;
  try {
    return JSON.parse(new TextDecoder().decode(fromB64url(body))) as T;
  } catch {
    return null;
  }
}

/** Хеш пароля: PBKDF2-SHA256, 100 000 итераций, соль 16 байт. */
export async function hashPassword(password: string, saltB64?: string): Promise<string> {
  const salt = saltB64 ? fromB64url(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 }, key, 256);
  return `pbkdf2$${b64url(salt)}$${b64url(new Uint8Array(bits))}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [, salt] = stored.split('$');
  if (!salt) return false;
  return safeEqual(await hashPassword(password, salt), stored);
}

/** Короткий хеш для кодов подтверждения (код живёт 5 минут, попыток 5). */
export async function hashCode(secret: string, code: string, otpId: string): Promise<string> {
  return hmac(secret, `${otpId}:${code}`);
}
