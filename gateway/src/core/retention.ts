/**
 * Срок хранения служебных записей шлюза. Без очистки коллекции растут бесконечно, а в `otp`, `otpWindow`
 * и `attempts` лежат номера телефонов — их нельзя держать дольше, чем нужно для защиты входа.
 *
 * Не трогаем: пароли (хеши), протоколы врача, шаги плана, имитацию оплаты — это данные пользователей.
 */
import type { Store } from './store.ts';

const HOUR = 3600_000;

export function pruneExpired(store: Store, now: number): number {
  let n = 0;
  n += store.prune<{ expiresAt: number }>('otp', (v) => v.expiresAt < now);
  n += store.prune<{ sent: number[] }>('otpWindow', (v) => !v.sent?.some((t) => t > now - HOUR));
  // Счётчик неудач живёт час с последней ошибки; блокировка — до своего срока.
  n += store.prune<{ lockedUntil: number; at?: number }>('attempts', (v) => v.lockedUntil < now && (v.at ?? 0) < now - HOUR);
  n += store.prune<{ refreshExpiresAt: number }>('sessions', (v) => v.refreshExpiresAt < now);
  n += store.prune<{ at: number }>('idem', (v) => v.at < now - 24 * HOUR);
  n += store.prune<{ exp: number }>('usedTickets', (v) => v.exp < now);
  n += store.prune<{ times?: number[] }>('demoWrites', (v) => !v.times?.some((t) => t > now - HOUR));
  n += store.prune<{ exp: number }>('docLinks', (v) => v.exp < now);
  return n;
}

/** Запускать не чаще раза в 10 минут: очистка обходит коллекции целиком. */
export function pruner(store: Store, now: () => number, everyMs = 10 * 60_000) {
  let last = 0;
  return () => {
    const t = now();
    if (t - last < everyMs) return;
    last = t;
    pruneExpired(store, t);
  };
}
