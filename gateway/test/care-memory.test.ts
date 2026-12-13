import { describe, expect, it } from 'vitest';
import type { Service } from '../../contracts/api.ts';
import { wordingOf, forgetChoice, listMemory, lookupMemory, memoryKey, MEMORY_POLICY, pruneMemory, recordChoice, type MemoryActor } from '../src/care/memory.ts';
import { Store } from '../src/core/store.ts';

const svc = (id: number, name: string): Service => ({ id, branchId: 2, categoryId: 1, name, price: 1000, priceMin: 1000, priceMax: 1000, durationMin: 15, online: false }) as Service;
const PRICE = [svc(1, 'ОАК (5 показателей)'), svc(2, 'ОАК с лейкоформулой и СОЭ'), svc(3, 'МРТ коленного сустава'), svc(4, 'МРТ головного мозга')];
const T0 = Date.parse('2030-01-10T06:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const ok = () => null;
const A: MemoryActor = { tenantId: 'md', branchId: 2, doctorId: 437 };
const B: MemoryActor = { tenantId: 'md', branchId: 2, doctorId: 512 };
const C: MemoryActor = { tenantId: 'md', branchId: 2, doctorId: 777 };
const KEY = memoryKey('lab', 'lab_cbc', 'ОАК через 2 недели');
const choose = (s: Store, a: MemoryActor, serviceId: number, min: number, key = KEY) =>
  recordChoice(s, a, key, { at: at(min), serviceId, serviceName: PRICE.find((p) => p.id === serviceId)?.name ?? 'Снятая с прайса услуга', quote: 'ОАК через 2 недели', action: 'chosen' });
const look = (s: Store, a: MemoryActor, key = KEY, price = PRICE, guard: (x: Service) => string | null = ok) => lookupMemory(s, a, key, price, guard, T0 + 3600_000);

describe('память выбора врача', () => {
  it('ключ: синонимы через концепт движка, разная анатомия — разные ключи, сроки не важны', () => {
    expect(memoryKey('lab', 'lab_cbc', 'ОАК через 2 недели')).toBe(memoryKey('lab', 'lab_cbc', 'Общий анализ крови'));
    expect(memoryKey('diagnostic', 'mri', 'МРТ коленного сустава')).not.toBe(memoryKey('diagnostic', 'mri', 'МРТ головного мозга'));
    expect(memoryKey('diagnostic', 'mri', 'МРТ коленного сустава через месяц')).toBe(memoryKey('diagnostic', 'mri', 'МРТ коленного сустава'));
    expect(memoryKey('specialist', 'consult:кардиолога', 'консультация детского кардиолога')).not.toBe(memoryKey('specialist', 'consult:кардиолога', 'консультация кардиолога'));
  });

  it('личный выбор действует только для этого врача', () => {
    const s = new Store();
    choose(s, A, 2, 0);
    expect(look(s, A).suggestion).toMatchObject({ serviceId: 2, scope: 'doctor', count: 1 });
    expect(look(s, A).suggestion!.reason).toMatch(/Вы выбирали эту услугу .* 1 раз, последний — 10\.01/u);
    expect(look(s, B).suggestion).toBeNull();
  });

  it('один врач, сколько бы раз ни выбрал, правило для филиала не создаёт', () => {
    const s = new Store();
    for (let i = 0; i < 10; i++) choose(s, A, 2, i);
    expect(look(s, A).suggestion).toMatchObject({ scope: 'doctor', count: 10 });
    expect(look(s, B).suggestion).toBeNull();
  });

  it('два врача выбрали одно — общая память филиала; расхождение — конфликт без выбора', () => {
    const s = new Store();
    choose(s, A, 2, 0);
    choose(s, B, 2, 5);
    expect(look(s, C).suggestion).toMatchObject({ serviceId: 2, scope: 'clinic', count: MEMORY_POLICY.clinicMinDoctors });
    choose(s, C, 1, 10);
    const r = look(s, { ...C, doctorId: 999 });
    expect(r.suggestion).toBeNull();
    expect(r.conflict?.map((x) => [x.serviceId, x.doctors])).toEqual([[2, 2], [1, 1]]);
    // Личный выбор врача важнее общего: у C свой выбор.
    expect(look(s, C).suggestion).toMatchObject({ serviceId: 1, scope: 'doctor' });
  });

  it('врач передумал — действует последний выбор, прежний упомянут в объяснении', () => {
    const s = new Store();
    choose(s, A, 1, 0);
    choose(s, A, 2, 5);
    const r = look(s, A).suggestion!;
    expect(r).toMatchObject({ serviceId: 2, count: 1 });
    expect(r.reason).toContain('Раньше вы выбирали «ОАК (5 показателей)»');
  });

  it('«забыть»: личный выбор и голос в памяти филиала уходят, история остаётся', () => {
    const s = new Store();
    choose(s, A, 2, 0);
    choose(s, B, 2, 5);
    expect(forgetChoice(s, A, KEY, at(10))).toBe(true);
    expect(look(s, A).suggestion).toBeNull();
    expect(look(s, C).suggestion).toBeNull();
    expect(forgetChoice(s, C, KEY, at(11))).toBe(false);
    choose(s, A, 2, 20);
    expect(look(s, A).suggestion).toMatchObject({ serviceId: 2, count: 1 });
  });

  it('изоляция: другой филиал и другая клиника память не видят', () => {
    const s = new Store();
    choose(s, A, 2, 0);
    choose(s, B, 2, 5);
    expect(look(s, { ...C, branchId: 3 }).suggestion).toBeNull();
    expect(look(s, { ...C, tenantId: 'other' }).suggestion).toBeNull();
    expect(look(s, { ...A, tenantId: 'other' }).suggestion).toBeNull();
  });

  it('общий демо-аккаунт: выбор живёт в песочнице сессии и не попадает в память филиала', () => {
    const s = new Store();
    const expert1: MemoryActor = { ...A, sandbox: 'sid-1' };
    const expert2: MemoryActor = { ...A, sandbox: 'sid-2' };
    choose(s, expert1, 2, 0);
    expect(look(s, expert1).suggestion).toMatchObject({ serviceId: 2, scope: 'doctor' });
    expect(look(s, expert2).suggestion).toBeNull();
    expect(look(s, A).suggestion).toBeNull();
    // Даже два эксперта под разными демо-врачами не создают правило филиала.
    choose(s, { ...B, sandbox: 'sid-3' }, 2, 1);
    expect(look(s, C).suggestion).toBeNull();
    // Песочница уходит вместе с сессией.
    expect(pruneMemory(s, T0, (sid) => sid !== 'sid-1')).toBe(1);
    expect(look(s, expert1).suggestion).toBeNull();
  });

  it('услуги нет в прайсе — память не применяется и объясняет почему', () => {
    const s = new Store();
    choose(s, A, 2, 0);
    const r = look(s, A, KEY, PRICE.filter((p) => p.id !== 2));
    expect(r.suggestion).toBeNull();
    expect(r.skipped).toContain('больше нет в прайсе');
  });

  it('память не обходит проверки совместимости движка', () => {
    const s = new Store();
    const key = memoryKey('diagnostic', 'mri', 'МРТ коленного сустава');
    choose(s, A, 4, 0, key);
    const guard = (x: Service) => (/головн/u.test(x.name) ? 'другая анатомия.' : null);
    const r = look(s, A, key, PRICE, guard);
    expect(r.suggestion).toBeNull();
    expect(r.skipped).toContain('другая анатомия');
  });

  it('старые события не учитываются; история ограничена', () => {
    const s = new Store();
    choose(s, A, 2, -(MEMORY_POLICY.ttlDays + 1) * 24 * 60);
    expect(look(s, A).suggestion).toBeNull();
    for (let i = 0; i < MEMORY_POLICY.historyCap + 15; i++) choose(s, A, 1, i);
    expect(look(s, A).suggestion!.count).toBe(MEMORY_POLICY.historyCap);
  });

  it('список «мои соответствия»: цитата, согласие с филиалом или конфликт', () => {
    const s = new Store();
    choose(s, A, 2, 0);
    choose(s, B, 2, 1);
    choose(s, A, 3, 2, memoryKey('diagnostic', 'mri', 'МРТ коленного сустава'));
    choose(s, B, 4, 3, memoryKey('diagnostic', 'mri', 'МРТ коленного сустава'));
    const list = listMemory(s, A, T0 + 3600_000);
    expect(list.map((x) => [x.serviceId, x.clinic])).toEqual([[3, 'conflict'], [2, 'agrees']]);
    expect(listMemory(s, { ...A, sandbox: 'sid-x' }, T0)).toEqual([]);
  });

  it("память — уточнение решения движка: не спорит с уверенным ответом при других словах, выбирает только среди вариантов", () => {
    const s = new Store();
    const key = memoryKey("lab", "lab_biochem", "Ферритин");
    recordChoice(s, A, key, { at: at(0), serviceId: 2, serviceName: "ОАК с лейкоформулой и СОЭ", quote: "Ферритин", action: "chosen" });
    const lookAt = (ctx: any) => lookupMemory(s, A, key, PRICE, ok, T0 + 3600_000, ctx).suggestion?.serviceId ?? null;
    // Движок уверенно выбрал услугу для «липидограммы» — выбор, сделанный для «ферритина», её не заменит.
    expect(lookAt({ quote: "Липидограмма", engineServiceId: 1, alternatives: [] })).toBeNull();
    // Те же слова — память действует (привычка врача для этой формулировки).
    expect(lookAt({ quote: "Ферритин через месяц", engineServiceId: 1, alternatives: [] })).toBe(2);
    // Движок сомневается — память выбирает только среди его вариантов.
    expect(lookAt({ quote: "Липидограмма", engineServiceId: null, alternatives: [3, 4] })).toBeNull();
    expect(lookAt({ quote: "Липидограмма", engineServiceId: null, alternatives: [2, 3] })).toBe(2);
    // Движок ничего не нашёл — нужна общая с рекомендацией лексика: «коагулограмма» ≠ «ОАК с лейкоформулой».
    expect(lookAt({ quote: "Коагулограмма", engineServiceId: null, alternatives: [] })).toBeNull();
    expect(wordingOf("Сдать ОАК через 2 недели")).toBe(wordingOf("ОАК"));
  });

  it("отрицание входит в ключ: «без седации» и «под седацией» — разные рекомендации", () => {
    expect(memoryKey("diagnostic", "fgds", "ФГДС без седации")).not.toBe(memoryKey("diagnostic", "fgds", "ФГДС под седацией"));
  });

  it('конфликт показывает только услуги из прайса и совместимые с рекомендацией', () => {
    const s = new Store();
    choose(s, A, 1, 0);
    choose(s, B, 2, 1);
    choose(s, C, 901, 2); // услуги 901 в прайсе нет
    const r = look(s, { ...A, doctorId: 999 }, KEY, PRICE, (x) => (x.id === 2 ? 'не совпадает' : null));
    // Остался один голос (за 1) — это не конфликт и не правило филиала (нужны два врача).
    expect(r.conflict).toBeUndefined();
    expect(r.suggestion).toBeNull();
    const r2 = look(s, { ...A, doctorId: 999 });
    expect(r2.conflict?.map((x) => x.serviceId).sort()).toEqual([1, 2]);
  });

  it('длинная цитата даёт короткий ключ без повторов', () => {
    const long = Array.from({ length: 60 }, (_, i) => 'показатель' + i).join(', ');
    const k = memoryKey('lab', 'lab_group', long);
    expect(k.length).toBeLessThanOrEqual(160);
    expect(memoryKey('lab', 'lab_group', long)).toBe(k);
    expect(memoryKey('lab', 'lab_group', 'калий калий натрий')).toBe(memoryKey('lab', 'lab_group', 'натрий калий'));
  });
});
