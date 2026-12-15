import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { GatewayError } from '../src/core/http.ts';
import { sessionRateLimit } from '../src/core/guard.ts';

/** Мини-приложение: токен «ok-<sid>» считается подписанным шлюзом, любой другой — поддельным. */
function app(o: { anon: number; perSession: number; sessionsPerIp: number }) {
  let t = 0;
  const a = new Hono();
  a.use('*', sessionRateLimit({
    anonPerIp: o.anon, perSession: o.perSession, sessionsPerIp: o.sessionsPerIp, windowMs: 60_000, trustProxy: 'cloudflare', now: () => t,
    sessionId: async (tok) => (tok.startsWith('ok-') ? tok.slice(3) : null),
  }));
  a.get('/x', (c) => c.text('ok'));
  a.onError((e, c) => c.text(e.message, e instanceof GatewayError ? (e.status as 429) : 500));
  const hit = (ip: string, token?: string) =>
    Promise.resolve(a.request('/x', { headers: { 'cf-connecting-ip': ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) } })).then((r: Response) => r.status);
  return { hit, tick: (ms: number) => (t += ms) };
}
const times = async (n: number, f: () => Promise<number>) => { const out: number[] = []; for (let i = 0; i < n; i++) out.push(await f()); return out; };

describe('лимит частоты по сессиям', () => {
  it('без входа — прежний лимит на IP', async () => {
    const s = app({ anon: 3, perSession: 3, sessionsPerIp: 10 });
    expect(await times(4, () => s.hit('1.1.1.1'))).toEqual([200, 200, 200, 429]);
  });

  it('поддельные токены считаются анонимными: случайным токеном лимит IP не обойти', async () => {
    const s = app({ anon: 3, perSession: 3, sessionsPerIp: 10 });
    const st = await Promise.all([...Array(5)].map((_, i) => s.hit('1.1.1.1', `fake-${i}`)));
    expect(st.filter((x: number) => x === 429).length).toBe(2);
  });

  it('эксперты в одной сети не съедают лимит друг друга', async () => {
    const s = app({ anon: 3, perSession: 3, sessionsPerIp: 10 });
    for (const sid of ['a', 'b', 'c']) expect(await times(3, () => s.hit('9.9.9.9', `ok-${sid}`))).toEqual([200, 200, 200]);
  });

  it('один эксперт не может превысить свой лимит', async () => {
    const s = app({ anon: 3, perSession: 3, sessionsPerIp: 10 });
    expect(await times(4, () => s.hit('9.9.9.9', 'ok-a'))).toEqual([200, 200, 200, 429]);
    expect(await s.hit('9.9.9.9', 'ok-b')).toBe(200);
  });

  it('общий потолок на IP для сессий сохраняется', async () => {
    const s = app({ anon: 3, perSession: 100, sessionsPerIp: 5 });
    const st = await Promise.all([...Array(8)].map((_, i) => s.hit('9.9.9.9', `ok-${i}`)));
    expect(st.filter((x: number) => x === 429).length).toBe(3);
  });

  it('через минуту счётчики сбрасываются', async () => {
    const s = app({ anon: 1, perSession: 1, sessionsPerIp: 10 });
    expect(await times(2, () => s.hit('1.1.1.1'))).toEqual([200, 429]);
    s.tick(60_001);
    expect(await s.hit('1.1.1.1')).toBe(200);
  });
});
