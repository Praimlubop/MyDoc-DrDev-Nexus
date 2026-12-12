import { describe, expect, it } from 'vitest';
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
