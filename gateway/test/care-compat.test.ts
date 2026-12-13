import { describe, expect, it } from 'vitest';
import type { Service } from '../../contracts/api.ts';
import { extractSteps, paramConflict, serviceGuard } from '../src/care/engine.ts';

/**
 * Классы ошибок H7 на новых формулировках (не фразы набора): сторона, длительность, нагрузка, кровоток, контраст, состояние.
 * Одна проверка (paramConflict) работает в правилах, памяти выбора врача (serviceGuard, нестрого), предложении BGE-M3
 * (serviceGuard, строго) и поиске услуги врачом. При противоречии услуга сама не выбирается.
 */
const svc = (id: number, name: string): Service => ({ id, branchId: 7, categoryId: 1, name, price: 1, priceMin: 1, priceMax: 1, durationMin: 20, online: true, firstDate: null, slotsCount: null });
const C: Service[] = [
  svc(401, 'УЗИ тазобедренного сустава справа'), svc(402, 'УЗИ тазобедренного сустава слева'), svc(403, 'УЗИ тазобедренных суставов (оба)'),
  svc(404, 'Холтеровское мониторирование ЭКГ (24 ч)'), svc(405, 'Холтеровское мониторирование ЭКГ (72 ч)'), svc(406, 'Тредмил-тест'), svc(407, 'ЭКГ (12 отведений)'),
  svc(408, 'Дуплексное сканирование вен нижних конечностей'), svc(409, 'КТ органов грудной клетки'), svc(410, 'КТ органов грудной клетки с внутривенным контрастированием'),
  svc(411, 'ОКТ сетчатки правого глаза (OD)'), svc(412, 'ОКТ сетчатки левого глаза (OS)'),
];
const run = (text: string, services = C) =>
  extractSteps([{ order: 1, title: 'Рекомендации', fields: [{ key: '1', label: '', type: 'textarea', required: false, value: text }] }], { date: '2030-01-05', title: 'Приём', specialty: 'терапевт', services });
const pick = (text: string, services = C) => run(text, services)[0]?.match?.serviceId ?? null;

describe('совместимость параметров: правила выбирают совместимую услугу', () => {
  it('сторона: правая, левая, обе, OD/OS; без стороны — выбор врача', () => {
    expect(pick('УЗИ левого тазобедренного сустава.')).toBe(402);
    expect(pick('УЗИ тазобедренного сустава справа через 2 недели.')).toBe(401);
    expect(pick('УЗИ обоих тазобедренных суставов.')).toBe(403);
    expect(pick('ОКТ сетчатки OD.')).toBe(411);
    const [any] = run('УЗИ тазобедренного сустава.');
    expect(any.match).toBeNull();
    expect(any.alternatives?.map((a) => a.serviceId)).toEqual([401, 402, 403]);
    const [both] = run('ОКТ сетчатки обоих глаз.');
    expect(both.match).toBeNull();
    expect(both.noMatchReason).toMatch(/нет варианта с такими параметрами/);
  });
  it('длительность: суточное = 24 ч, «трое суток» = 72 ч', () => {
    expect(pick('Суточное мониторирование ЭКГ по Холтеру.')).toBe(404);
    expect(pick('Холтер ЭКГ на трое суток.')).toBe(405);
    expect(pick('ХМ-ЭКГ 72 часа.')).toBe(405);
  });
  it('нагрузка: в покое ≠ тредмил; ЭКГ ≠ Холтер', () => {
    expect(pick('ЭКГ в покое.')).toBe(407);
    expect(pick('Нагрузочная проба на тредмиле.')).toBe(406);
    expect(pick('Если давление выше 150 сделать ЭКГ.')).toBe(407);
  });
  it('кровоток и контраст', () => {
    expect(pick('Дуплексное сканирование вен ног.')).toBe(408);
    expect(pick('КТ ОГК нативно.')).toBe(409);
    expect(pick('КТ грудной клетки с контрастом.')).toBe(410);
    const [s] = run('УЗИ почек с допплерографией.', [svc(501, 'УЗИ почек')]);
    expect(s.match).toBeNull();
    expect(s.noMatchReason).toMatch(/оценкой кровотока/);
  });
  it('условие перед глаголом без знаков препинания сохраняется', () => {
    const [s] = run('При возобновлении болей пройти УЗИ тазобедренного сустава слева.');
    expect(s.condition).toBe('При возобновлении болей');
    expect(s.match?.serviceId).toBe(402);
  });
});

describe('та же проверка — для памяти врача и BGE-M3', () => {
  const s = (name: string) => svc(1, name);
  it('противоречие блокирует и память (нестрого), и семантическое предложение (строго)', () => {
    for (const [text, name] of [
      ['УЗИ правого коленного сустава', 'УЗИ левого коленного сустава'],
      ['ЭКГ без нагрузки', 'ЭКГ с физической нагрузкой'],
      ['Холтер на 48 часов', 'Холтеровское мониторирование 24 часа'],
      ['УЗИ почек с оценкой кровотока', 'УЗИ почек без оценки кровотока'],
      ['МРТ головного мозга без контраста', 'МРТ головного мозга с контрастом'],
      ['ЭЭГ сна', 'ЭЭГ бодрствования'],
    ]) {
      expect(serviceGuard(text, s(name), false), `${text} → ${name}`).not.toBeNull();
      expect(serviceGuard(text, s(name), true), `${text} → ${name}`).not.toBeNull();
    }
  });
  it('параметр только в услуге: память врача допускает, BGE-M3 сам не предлагает', () => {
    expect(serviceGuard('УЗИ коленного сустава', s('УЗИ левого коленного сустава'), false)).toBeNull();
    expect(serviceGuard('УЗИ коленного сустава', s('УЗИ левого коленного сустава'), true)).toMatch(/сторона/);
    expect(serviceGuard('ЭКГ', s('ЭКГ с нагрузкой'), true)).toMatch(/нагрузк/);
  });
  it('стандартный объём и отрицания — не противоречие', () => {
    expect(paramConflict('Маммография', 'Маммография двусторонняя', true)).toBeNull();
    expect(paramConflict('ФГДС — седация не нужна', 'ФГДС', true)).toBeNull();
    expect(paramConflict('ПГТТ с 75 г глюкозы', 'Пероральный глюкозотолерантный тест (ПГТТ) 75 г', true)).toBeNull();
    expect(paramConflict('ПГТТ с 75 г глюкозы', 'ПГТТ 50 г', true)).toMatch(/75/);
  });
});
