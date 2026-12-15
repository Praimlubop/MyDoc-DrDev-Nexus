import { describe, expect, it } from 'vitest';
import { MyDocClient } from '../src/mydoc/client.ts';

/** Поддельный MyDoc: отвечает через delayMs, запоминает время старта каждого запроса. */
function fakeMyDoc(delayMs = 50) {
  const starts: Array<{ at: number; url: string; method: string }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const t0 = Date.now();
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    starts.push({ at: Date.now() - t0, url: String(url), method: init?.method ?? 'GET' });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, delayMs));
    inFlight--;
    return new Response(JSON.stringify({ IsSuccess: true, Data: [{ url: String(url), n: starts.length }] }), { status: 200 });
  }) as unknown as typeof fetch;
  return { starts, fetchImpl, maxInFlight: () => maxInFlight };
}

describe('MyDoc: одновременная работа нескольких экспертов', () => {
  it('одинаковые GET, которые ждут ответа, уходят в MyDoc один раз', async () => {
    const f = fakeMyDoc(40);
    const c = new MyDocClient({ token: 't', minIntervalMs: 0, maxConcurrent: 3, fetchImpl: f.fetchImpl });
    const res = await Promise.all([...Array(6)].map(() => c.get('/patients', { id: 1 })));
    expect(f.starts.length).toBe(1);
    expect(c.stats.deduped).toBe(5);
    expect(new Set(res.map((r) => JSON.stringify(r))).size).toBe(1);
  });

  it('разные адреса не склеиваются: чужой пациент не получает чужой ответ', async () => {
    const f = fakeMyDoc(20);
    const c = new MyDocClient({ token: 't', minIntervalMs: 0, maxConcurrent: 3, fetchImpl: f.fetchImpl });
    const [a, b] = await Promise.all([c.get<Array<{ url: string }>>('/journal', { patient_id: 1 }), c.get<Array<{ url: string }>>('/journal', { patient_id: 2 })]);
    expect(f.starts.length).toBe(2);
    expect(a.Data?.[0].url).toContain('patient_id=1');
    expect(b.Data?.[0].url).toContain('patient_id=2');
  });

  it('частота стартов не выше одного в minIntervalMs, даже когда ответы перекрываются', async () => {
    const f = fakeMyDoc(120);
    const c = new MyDocClient({ token: 't', minIntervalMs: 50, maxConcurrent: 3, fetchImpl: f.fetchImpl });
    await Promise.all([...Array(5)].map((_, i) => c.get('/slots', { i })));
    const gaps = f.starts.slice(1).map((s, i) => s.at - f.starts[i].at);
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(45);
    expect(f.maxInFlight()).toBeGreaterThan(1);
    expect(f.maxInFlight()).toBeLessThanOrEqual(3);
  });

  it('одновременно ждут ответа не больше maxConcurrent запросов', async () => {
    const f = fakeMyDoc(80);
    const c = new MyDocClient({ token: 't', minIntervalMs: 0, maxConcurrent: 2, fetchImpl: f.fetchImpl });
    await Promise.all([...Array(6)].map((_, i) => c.get('/x', { i })));
    expect(f.maxInFlight()).toBe(2);
  });

  it('по умолчанию — строго по очереди, как раньше', async () => {
    const f = fakeMyDoc(30);
    const c = new MyDocClient({ token: 't', minIntervalMs: 0, fetchImpl: f.fetchImpl });
    await Promise.all([...Array(4)].map((_, i) => c.get('/x', { i })));
    expect(f.maxInFlight()).toBe(1);
  });

  it('после записи новое чтение не присоединяется к ответу, начатому до неё, и он не попадает в кэш', async () => {
    const f = fakeMyDoc(60);
    const c = new MyDocClient({ token: 't', minIntervalMs: 0, maxConcurrent: 3, fetchImpl: f.fetchImpl });
    const before = c.get('/journal', { patient_id: 1 }, 60_000);
    await new Promise((r) => setTimeout(r, 5));
    await c.post('/journal', { x: 1 });
    const after = await c.get('/journal', { patient_id: 1 }, 60_000);
    await before;
    const gets = f.starts.filter((s) => s.method === 'GET');
    expect(gets.length).toBe(2);
    const again = await c.get('/journal', { patient_id: 1 }, 60_000);
    expect(JSON.stringify(again)).toBe(JSON.stringify(after));
    expect(f.starts.filter((s) => s.method === 'GET').length).toBe(2);
  });

  it('ошибка одного запроса не ломает очередь и не остаётся в общих ответах', async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n++;
      if (n === 1) throw new Error('network');
      return new Response(JSON.stringify({ IsSuccess: true, Data: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const c = new MyDocClient({ token: 't', minIntervalMs: 0, maxConcurrent: 3, fetchImpl });
    await expect(c.get('/x')).rejects.toThrow();
    await expect(c.get('/x')).resolves.toMatchObject({ IsSuccess: true });
  });
});
