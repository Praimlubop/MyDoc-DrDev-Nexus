import { describe, expect, it } from 'vitest';
import { Gateway } from '../src/worker.ts';

/** Поддельное хранилище Durable Object: таблица строк в памяти, переживает «перезапуск» объекта. */
function fakeState() {
  let rows: Array<{ i: number; v: string }> = [];
  const sql = {
    exec(q: string, ...b: unknown[]) {
      if (q.startsWith('DELETE')) rows = [];
      else if (q.startsWith('INSERT')) rows.push({ i: b[0] as number, v: b[1] as string });
      const out = q.startsWith('SELECT') ? [...rows].sort((a, z) => a.i - z.i).map((r) => ({ v: r.v })) : [];
      return { toArray: () => out };
    },
  };
  return { rows: () => rows, state: { storage: { sql, transactionSync: <T>(fn: () => T) => fn() } } };
}

const ENV = { GATEWAY_ENV: 'test', SESSION_SECRET: 'x'.repeat(48), MYDOC_TOKEN_MD: 'test-token-not-real' };

describe('облачный шлюз (Durable Object)', () => {
  it('хранилище переживает перезапуск объекта; без изменений не пишет', async () => {
    const { state, rows } = fakeState();
    const a = new Gateway(state, ENV) as any;
    a.store.set('probe', 'k', { text: 'Проверка '.repeat(100_000) });
    a.store.flushNow();
    expect(rows().length).toBeGreaterThan(1); // большая коллекция режется на части
    const b = new Gateway(state, ENV) as any;
    expect(b.store.get('probe', 'k').text.startsWith('Проверка')).toBe(true);
    const before = rows();
    b.store.flushNow();
    expect(rows()).toBe(before); // повторная запись не нужна
  });

  it('health отвечает, неизвестный маршрут — 404', async () => {
    const { state } = fakeState();
    const g = new Gateway(state, ENV);
    expect((await g.fetch(new Request('https://gw.test/v1/health'))).status).toBe(200);
    expect((await g.fetch(new Request('https://gw.test/nope'))).status).toBe(404);
  });
});

describe('IP клиента за Cloudflare', () => {
  it('X-Forwarded-For не обходит лимит: учитывается только CF-Connecting-IP', async () => {
    const { state } = fakeState();
    const g = new Gateway(state, { ...ENV, TRUST_PROXY: 'cloudflare', AUTH_RATE_LIMIT_PER_MIN: '2' });
    const hit = (xff: string) =>
      g.fetch(new Request('https://gw.test/v1/auth/otp/request', { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': xff, 'content-type': 'application/json' }, body: '{}' }));
    const codes = [(await hit('1.1.1.1')).status, (await hit('2.2.2.2')).status, (await hit('3.3.3.3')).status];
    expect(codes[2]).toBe(429);
  });
});

describe('клиент MyDoc в Workers', () => {
  it('глобальный fetch вызывается без чужого this (иначе в Workers «Illegal invocation»)', async () => {
    const { MyDocClient } = await import('../src/mydoc/client.ts');
    const orig = globalThis.fetch;
    let thisSeen: unknown = 'none';
    globalThis.fetch = function (this: unknown) {
      thisSeen = this;
      return Promise.resolve(new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: [] }), { status: 200 }));
    } as typeof fetch;
    try {
      await new MyDocClient({ token: 't', minIntervalMs: 0 }).get('branches');
      expect(thisSeen === undefined || thisSeen === globalThis).toBe(true);
    } finally {
      globalThis.fetch = orig;
    }
  });
});
