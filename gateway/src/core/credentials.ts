/**
 * Пароли пациента и врача (ТЗ 2.1, 2.2). В API MyDoc методов входа нет — пароли хранит шлюз (source: local):
 * только хеш PBKDF2, сам пароль нигде не сохраняется.
 *
 * Откуда берётся пароль:
 *  - пациент: временный пароль после первой записи (в пилоте уходит в WhatsApp через канал клиники; здесь — имитация);
 *  - любой пользователь: вход по коду из WhatsApp → «Задать пароль» (так же — «Забыли пароль»).
 */
import type { Role } from '../../../contracts/api.ts';
import { checkPassword, hashPassword } from './crypto.ts';
import type { Store } from './store.ts';
import type { TenantRegistry } from './tenants.ts';

export const CREDENTIALS = 'credentials';
export interface Credential { phone: string; role: Role; hash: string; updatedAt: number; temporary?: boolean }

const key = (role: Role, phone: string) => `${role}:${phone}`;
/** Без похожих символов (0/O, 1/l/I): пароль читают из сообщения и вводят вручную. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function temporaryPassword(len = 10): string {
  let out = '';
  while (out.length < len) {
    const [x] = crypto.getRandomValues(new Uint8Array(1));
    if (x < 248) out += ALPHABET[x % ALPHABET.length];
  }
  // Хотя бы одна цифра и одна буква — тот же минимум, что требуем от своего пароля.
  return /\d/.test(out) && /[a-z]/.test(out) ? out : temporaryPassword(len);
}

export function getCredential(store: Store, role: Role, phone: string): Credential | undefined {
  return store.get<Credential>(CREDENTIALS, key(role, phone));
}

export async function setCredential(store: Store, role: Role, phone: string, password: string, now: number, temporary = false) {
  store.set<Credential>(CREDENTIALS, key(role, phone), { phone, role, hash: await hashPassword(password), updatedAt: now, ...(temporary ? { temporary } : {}) });
}

export async function verifyCredential(store: Store, role: Role, phone: string, password: string): Promise<boolean> {
  const c = getCredential(store, role, phone);
  return !!c && (await checkPassword(password, c.hash));
}

let dummy: Promise<string> | undefined;
/** Тот же расчёт PBKDF2, что при проверке настоящего пароля, — чтобы время ответа не выдавало, есть ли пароль у номера. */
export async function burnHash(password: string): Promise<void> {
  dummy ??= hashPassword('timing-equalizer');
  await checkPassword(password, await dummy);
}

/** Требования к своему паролю: 8–64 символа, буквы и цифры. Пароль не должен совпадать с номером телефона. */
export function passwordProblem(password: string, phone: string): string | null {
  if (password.length < 8) return 'Пароль — не меньше 8 символов.';
  if (password.length > 64) return 'Пароль — не больше 64 символов.';
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) return 'В пароле нужны и буквы, и цифры.';
  if (password.replace(/\D/g, '').includes(phone.slice(-7))) return 'Пароль не должен содержать номер телефона.';
  return null;
}

export interface ManagerAccount { hash: string; tenantId: string }

/**
 * Учётные записи руководителей из секрета MANAGER_ACCOUNTS: JSON [{ phone, hash, tenantId }], hash — PBKDF2
 * (scripts/manager-accounts.mjs). Роль manager выдаётся только отсюда, только для тестового стенда и только для клиники,
 * подключённой к шлюзу. Номер из DEMO_PHONES исключён: демо-доступ не должен открывать финансовую аналитику.
 */
export function parseManagerAccounts(raw: string | undefined, registry: TenantRegistry, demoPhones: ReadonlySet<string> = new Set()): Map<string, ManagerAccount> {
  const out = new Map<string, ManagerAccount>();
  if (!raw) return out;
  try {
    const list = JSON.parse(raw) as Array<{ phone?: unknown; hash?: unknown; tenantId?: unknown }>;
    for (const item of Array.isArray(list) ? list : []) {
      const phone = String(item.phone ?? '').replace(/\D/g, '');
      const tenant = typeof item.tenantId === 'string' ? registry.get(item.tenantId) : undefined;
      const ok = /^7\d{10}$/.test(phone) && !demoPhones.has(phone) && !!tenant?.config.testStand && typeof item.hash === 'string' && /^pbkdf2\$[\w-]+\$[\w-]+$/.test(item.hash);
      if (ok) out.set(phone, { hash: item.hash as string, tenantId: item.tenantId as string });
      else console.warn('MANAGER_ACCOUNTS: запись пропущена — неверный формат, клиника не тестовый стенд или номер демо-аккаунта.');
    }
  } catch {
    console.warn('MANAGER_ACCOUNTS: не JSON, не используется.');
  }
  return out;
}
