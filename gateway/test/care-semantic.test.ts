import { describe, expect, it } from 'vitest';
import type { Service } from '../../contracts/api.ts';
import { expandForSearch, SEMANTIC_POLICY, SemanticSearch, type EmbeddingProvider } from '../src/care/semantic.ts';
import { Store } from '../src/core/store.ts';

/** Детерминированная замена модели для тестов: триграммы символов в 128-мерный вектор. Качество модели здесь не проверяем. */
function fakeProvider(): EmbeddingProvider & { calls: number; texts: string[] } {
  const p = {
    model: 'fake-trigram',
    calls: 0,
    texts: [] as string[],
    async embed(texts: string[]) {
      p.calls++;
      p.texts.push(...texts);
      return texts.map((t) => {
        const v = new Array(128).fill(0);
        const s = ` ${t} `;
        for (let i = 0; i + 3 <= s.length; i++) {
          let h = 0;
          for (const ch of s.slice(i, i + 3)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
          v[h % 128] += 1;
        }
        return v;
      });
    },
  };
  return p;
}
const svc = (id: number, name: string): Service => ({ id, branchId: 2, categoryId: 1, name, price: 1, priceMin: 1, priceMax: 1, durationMin: 15, online: false }) as Service;
const PRICE = [svc(1, 'Общий анализ крови (5 показателей)'), svc(2, 'Общий анализ мочи'), svc(3, 'МРТ коленного сустава'), svc(4, 'МРТ головного мозга'), svc(5, 'Тиреотропный гормон (ТТГ)')];
const STAND = { id: 'md', testStand: true };
const T = Date.parse('2030-01-10T06:00:00Z');

describe('семантический поиск услуг', () => {
  it('сокращения врача раскрываются для поиска', () => {
    expect(expandForSearch('ОАК через 2 недели')).toBe('общий анализ крови');
    expect(expandForSearch('ТРУЗИ')).toContain('предстательной железы');
    expect(expandForSearch('АТ-ТПО')).toBe('антитела к тиреопероксидазе');
  });

  it('клиника не тестовый стенд — модель не вызывается, поиск по словам с объяснением', async () => {
    const p = fakeProvider();
    const s = new SemanticSearch({ store: new Store(), provider: p, now: () => T });
    const r = await s.search({ id: 'real', testStand: false }, 2, 'ОАК', PRICE);
    expect(p.calls).toBe(0);
    expect(r.mode).toBe('lexical');
    expect(r.fallbackReason).toContain('только на тестовом стенде');
    expect(r.items[0].serviceId).toBe(1);
  });

  it('в модель уходят только названия услуг и запрос; прайс кэшируется, повторный запрос бесплатен', async () => {
    const p = fakeProvider();
    const store = new Store();
    const s = new SemanticSearch({ store, provider: p, now: () => T });
    const r1 = await s.search(STAND, 2, 'ОАК', PRICE);
    expect(r1.mode).toBe('semantic');
    expect(r1.items[0].serviceId).toBe(1);
    expect(r1.modelCalls).toBe(2);
    expect(p.texts.every((t) => PRICE.some((x) => expandForSearch(x.name) === t) || t === 'общий анализ крови')).toBe(true);
    expect((await s.search(STAND, 2, 'МРТ колена', PRICE)).modelCalls).toBe(1);
    expect((await s.search(STAND, 2, 'ОАК', PRICE)).modelCalls).toBe(0);
    // Новый экземпляр (перезапуск шлюза) берёт векторы прайса из хранилища.
    const s2 = new SemanticSearch({ store, provider: p, now: () => T });
    expect((await s2.search(STAND, 2, 'ОАК', PRICE)).modelCalls).toBe(1);
    expect(store.get<{ calls: number }>('aiUsage', '2030-01-10')!.calls).toBe(4);
  });

  it('персональные данные из цитаты не уходят в модель', async () => {
    const p = fakeProvider();
    const s = new SemanticSearch({ store: new Store(), provider: p, now: () => T });
    // Синтетика: номер и ИИН выдуманы в формате тестового стенда.
    await s.search(STAND, 2, 'ОАК, связаться: Тестова Анна +7 700 000 00 21, ИИН 000000000000', PRICE);
    const sent = p.texts.join(' | ');
    expect(sent).not.toMatch(/700 ?000|000000000000|тестова|анна/iu);
    expect(sent).toContain('скрыто');
  });

  it('прайс изменился — векторы пересчитываются', async () => {
    const p = fakeProvider();
    const s = new SemanticSearch({ store: new Store(), provider: p, now: () => T });
    await s.search(STAND, 2, 'ОАК', PRICE);
    const r = await s.search(STAND, 2, 'ОАК', [...PRICE, svc(6, 'Общий анализ крови с лейкоформулой')]);
    expect(r.modelCalls).toBe(1);
  });

  it('несовместимая по проверкам движка услуга не предлагается: в конце и с причиной', async () => {
    const s = new SemanticSearch({ store: new Store(), provider: fakeProvider(), now: () => T });
    const guard = (x: Service) => (/головн/u.test(x.name) ? 'другая анатомия' : null);
    const r = await s.search(STAND, 2, 'МРТ головного мозга', PRICE, { guard });
    expect(r.items[0].incompatible).toBeUndefined();
    const head = r.items.find((x) => x.serviceId === 4)!;
    expect(head.incompatible).toBe('другая анатомия');
    expect(r.items.indexOf(head)).toBeGreaterThan(r.items.findIndex((x) => !x.incompatible));
  });

  it('модель недоступна — поиск по словам, без ошибки для врача', async () => {
    const broken: EmbeddingProvider = { model: 'x', embed: async () => { throw new Error('503'); } };
    const r = await new SemanticSearch({ store: new Store(), provider: broken, now: () => T }).search(STAND, 2, 'ОАК', PRICE);
    expect(r.mode).toBe('lexical');
    expect(r.fallbackReason).toContain('недоступна');
    expect(r.items[0].serviceId).toBe(1);
  });

  it('модель зависла — таймаут и поиск по словам', async () => {
    const hang: EmbeddingProvider = { model: 'x', embed: () => new Promise(() => {}) };
    const t0 = Date.now();
    const r = await new SemanticSearch({ store: new Store(), provider: hang, now: () => T }).search(STAND, 2, 'ОАК', PRICE);
    expect(r.mode).toBe('lexical');
    expect(Date.now() - t0).toBeLessThan(SEMANTIC_POLICY.timeoutMs + 1000);
  }, 10_000);

  it('суточный бюджет и лимит в минуту не превышаются', async () => {
    const store = new Store();
    store.set('aiUsage', '2030-01-10', { tokens: SEMANTIC_POLICY.dailyTokenBudget, calls: 1 });
    const p = fakeProvider();
    const r = await new SemanticSearch({ store, provider: p, now: () => T }).search(STAND, 2, 'ОАК', PRICE);
    expect(p.calls).toBe(0);
    expect(r.fallbackReason).toContain('Суточный бюджет');

    const s = new SemanticSearch({ store: new Store(), provider: fakeProvider(), now: () => T });
    let last = null as null | string | undefined;
    for (let i = 0; i < SEMANTIC_POLICY.callsPerMinute + 2; i++) last = (await s.search(STAND, 2, `запрос ${i}`, PRICE)).fallbackReason;
    expect(last).toContain('в минуту');
  });

  it('без провайдера (локальный шлюз без Workers AI) — обычный поиск', async () => {
    const r = await new SemanticSearch({ store: new Store(), provider: null, now: () => T }).search(STAND, 2, 'гормон щитовидной', PRICE);
    expect(r.mode).toBe('lexical');
    expect(r.fallbackReason).toContain('не подключена');
  });

  it('параллельные поиски строят индекс один раз и не обходят бюджет; лимит на пользователя', async () => {
    const p = fakeProvider();
    const s = new SemanticSearch({ store: new Store(), provider: p, now: () => T });
    const queries = Array.from({ length: 10 }, () => 'общий анализ крови');
    const res = await Promise.all(queries.map((q, i) => s.search(STAND, 2, q, PRICE, { actor: 'u' + i })));
    expect(res.every((r) => r.mode === 'semantic')).toBe(true);
    expect(p.calls).toBe(2); // одно построение индекса и один вектор запроса
    // Один пользователь: после 10 вызовов модели в минуту — поиск по словам с причиной; другие пользователи не страдают.
    const solo = new SemanticSearch({ store: new Store(), provider: fakeProvider(), now: () => T });
    let last;
    for (let i = 0; i < SEMANTIC_POLICY.actorCallsPerMinute + 1; i++) last = await solo.search(STAND, 2, 'запрос ' + i, PRICE, { actor: 'same' });
    expect(last!.mode).toBe('lexical');
    expect(last!.fallbackReason).toMatch(/Слишком много поисков/);
    expect((await solo.search(STAND, 2, 'другой', PRICE, { actor: 'other' })).mode).toBe('semantic');
  });
});
