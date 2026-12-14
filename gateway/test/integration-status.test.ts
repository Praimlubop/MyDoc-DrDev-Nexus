import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';

const SECRET = 'x'.repeat(40);

/** Подставной MyDoc: два филиала, услуги, врачи, даты. В ответах есть ФИО и токены не нужны — проверяем, что наружу уходят только количества. */
function fakeFetch(opts: { failAvailability?: boolean } = {}) {
  const calls: string[] = [];
  const ok = (Data: unknown) => new Response(JSON.stringify({ IsSuccess: true, Data }), { status: 200 });
  const fn = async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    calls.push(path);
    if (path === 'branches') return ok([{ id: 1, name: 'Первый филиал', short_name: '', director: 'Директор Тестовый', bin: '000000000000' }, { id: 2, name: 'Второй', short_name: 'MD-2', director: '', bin: '' }]);
    if (path === 'bookingservices') return ok({ categories: [], services: [{ id: 10, name: 'Приём терапевта', first_date: '2026-12-15' }, { id: 11, name: 'ОАК', first_date: null }] });
    if (path === 'bookingstaff') return ok([{ id: 7, fullname: 'Иванова Анна Сергеевна', position: 'Терапевт' }]);
    if (path === 'bookingavailability') {
      if (opts.failAvailability) return new Response(JSON.stringify({ IsSuccess: false, Error: 'secret internal detail token=abc' }), { status: 500 });
      return ok({ available_dates: ['2026-12-15', '2026-12-16', '2026-12-17'], slots: [] });
    }
    return ok([]);
  };
  return { fn, calls };
}

function makeApp(opts: { failAvailability?: boolean } = {}) {
  const fake = fakeFetch(opts);
  const md = TENANTS.filter((t) => t.id === TENANTS[0].id);
  const registry = new TenantRegistry({ [md[0].tokenEnv]: 'test' }, md, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fake.fn }));
  const app = createApp({ SESSION_SECRET: SECRET, GATEWAY_COMMIT: 'abc1234' }, { registry, store: new Store() });
  return { app, calls: fake.calls };
}

describe('GET /v1/integration/status', () => {
  it('делает настоящие запросы к MyDoc и отдаёт только количества', async () => {
    const { app, calls } = makeApp();
    const res = await app.request('/v1/integration/status');
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    const d = body.data;
    expect(d.gateway.commit).toBe('abc1234');
    expect(d.tenants).toHaveLength(1);
    const t = d.tenants[0];
    expect(t.probes[0]).toMatchObject({ method: 'GET /branches', ok: true, count: 2 });
    expect(t.branches.map((b: any) => b.name)).toEqual(['Первый филиал', 'MD-2']);
    expect(t.branches[0].sampleService).toBe('Приём терапевта');
    expect(t.branches[0].probes.map((p: any) => [p.method, p.count])).toEqual([
      ['GET /bookingservices', 2],
      ['GET /bookingstaff', 1],
      ['GET /bookingavailability', 3],
    ]);
    expect(t.lastOkAt).not.toBeNull();
    expect(calls).toEqual(['branches', 'bookingservices', 'bookingstaff', 'bookingavailability', 'bookingservices', 'bookingstaff', 'bookingavailability']);
    // Ни ФИО врачей, ни директора, ни БИН наружу не уходят.
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/Иванова|Директор|000000000000|token/);
  });

  it('повторный запрос в течение минуты не нагружает MyDoc', async () => {
    const { app, calls } = makeApp();
    await app.request('/v1/integration/status');
    const n = calls.length;
    const again = (await (await app.request('/v1/integration/status')).json()) as any;
    expect(calls.length).toBe(n);
    expect(again.data.cachedForSec).toBeGreaterThanOrEqual(0);
  });

  it('ошибка MyDoc видна как ошибка, без текста ответа', async () => {
    const { app } = makeApp({ failAvailability: true });
    const d = ((await (await app.request('/v1/integration/status')).json()) as any).data;
    const p = d.tenants[0].branches[0].probes.find((x: any) => x.method === 'GET /bookingavailability');
    expect(p.ok).toBe(false);
    expect(p.count).toBeNull();
    expect(p.error).toBeTruthy();
    expect(JSON.stringify(d)).not.toMatch(/secret internal|token=abc/);
    expect(d.tenants[0].errors).toBeGreaterThan(0);
  });
});
