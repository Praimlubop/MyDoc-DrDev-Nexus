import { describe, expect, it } from 'vitest';
import { pruneExpired } from '../src/core/retention.ts';
import { Store, type Collection } from '../src/core/store.ts';

/** Хранилище переживает перезапуск шлюза: локальные протоколы и подтверждённые шаги не теряются. */
describe('хранилище шлюза', () => {
  it('сохраняет данные и читает их после «перезапуска», в том числе при немедленной остановке', () => {
    let disk: string | null = null;
    const persistence = {
      load: () => (disk ? (JSON.parse(disk) as Record<string, Collection>) : null),
      save: (d: Record<string, Collection>) => {
        disk = JSON.stringify(d);
      },
    };
    const a = new Store(persistence);
    a.set('protocols', 'md:304991', { id: 'local:1', final: true, syncedToMis: false });
    a.set('care_steps', 'step:1', { id: 'step:1', status: 'confirmed' });
    expect(disk).toBeNull(); // запись отложена на 200 мс
    a.flushNow(); // как при SIGTERM
    const b = new Store(persistence);
    expect(b.get('protocols', 'md:304991')).toMatchObject({ final: true, syncedToMis: false });
    expect(b.get('care_steps', 'step:1')).toMatchObject({ status: 'confirmed' });
  });
});

describe('срок хранения служебных записей', () => {
  it('просроченные коды, сессии, журналы и счётчики удаляются; пароли и данные пользователей остаются', () => {
    const now = Date.UTC(2030, 0, 10);
    const s = new Store();
    s.set('otp', 'old', { expiresAt: now - 1 });
    s.set('otp', 'live', { expiresAt: now + 60_000 });
    s.set('otpWindow', '77000000001', { sent: [now - 2 * 3600_000] });
    s.set('attempts', 'login:patient:77000000001', { fails: 2, lockedUntil: 0, at: now - 2 * 3600_000 });
    s.set('attempts', 'login:patient:77000000002', { fails: 0, lockedUntil: now + 60_000, at: now });
    s.set('sessions', 'gone', { refreshExpiresAt: now - 1 });
    s.set('sessions', 'alive', { refreshExpiresAt: now + 1 });
    s.set('idem', 'x', { state: 'done', at: now - 25 * 3600_000 });
    s.set('usedTickets', 't', { exp: now - 1 });
    s.set('credentials', 'patient:77000000001', { hash: 'h', updatedAt: 0 });
    s.set('care_steps', 'step:1', { status: 'confirmed' });
    expect(pruneExpired(s, now)).toBe(6);
    expect(Object.keys(Object.fromEntries(s.values('otp').map((v: any) => [v.expiresAt, 1])))).toHaveLength(1);
    expect(s.get('attempts', 'login:patient:77000000002')).toBeDefined();
    expect(s.get('sessions', 'alive')).toBeDefined();
    expect(s.get('credentials', 'patient:77000000001')).toBeDefined();
    expect(s.get('care_steps', 'step:1')).toBeDefined();
  });
});
