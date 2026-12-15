import { describe, expect, it } from 'vitest';
import type { Service } from '../../contracts/api.ts';
import { analyzeSteps } from '../src/care/engine.ts';

/**
 * Quality Monitor, набор H8 (15.12): 20 вымышленных рекомендаций, написанных до прогона и не подгонявшихся под правила
 * (другие специальности, сокращения, разговорные названия, условия, услуги, которых нет в прайсе).
 * Эталон: какие услуги прайса должны быть выбраны (ids), «нет» — услуги в прайсе нет и автоматически выбирать нечего,
 * условие — есть ли оно в тексте. Ошибки НЕ исправлялись правками правил: набор измеряет текущее качество.
 * Результат первого прогона записан в docs/NEXUS_AGENTS.md; тест фиксирует его как нижнюю границу (регрессия).
 */
const svc = (id: number, name: string): Service => ({ id, name, branchId: 77, price: 5000, priceMin: 5000, priceMax: 5000, durationMin: 30, online: true, categoryId: 1 });
const PRICE: Service[] = [
  svc(1, 'Консультация врача терапевта'), svc(2, 'Консультация невролога'), svc(3, 'Консультация эндокринолога'), svc(4, 'Консультация офтальмолога'),
  svc(5, 'Консультация гастроэнтеролога'), svc(6, 'ОАК'), svc(7, 'Глюкоза крови'), svc(8, 'Гликированный гемоглобин (HbA1c)'), svc(9, 'ТТГ'),
  svc(10, 'Липидный профиль'), svc(11, 'ЭКГ'), svc(12, 'ЭхоКГ'), svc(13, 'УЗИ щитовидной железы'), svc(14, 'УЗИ органов брюшной полости'),
  svc(15, 'ЭГДС (гастроскопия)'), svc(16, 'Рентгенография органов грудной клетки'), svc(17, 'МРТ головного мозга'), svc(18, 'ЭЭГ'),
  svc(19, 'Биохимический анализ крови'), svc(20, 'Суточное мониторирование АД'),
];

/** [текст, ожидаемые id услуг | 'нет', есть ли условие] */
export const H8: Array<[string, number[] | 'нет', boolean]> = [
  ['Контроль ТТГ через 3 месяца.', [9], false],
  ['Ферритин сдать натощак в течение недели.', 'нет', false],
  ['ЭГДС планово в течение месяца.', [15], false],
  ['Консультация эндокринолога при HbA1c выше 7%.', [3], true],
  ['Повторно ЭКГ с нагрузкой.', 'нет', false],
  ['ЭЭГ в динамике через 2 месяца.', [18], false],
  ['Осмотр окулиста раз в год.', [4], false],
  ['Липидограмма через 6 недель после начала диеты.', [10], false],
  ['К невропатологу на приём через 10 дней.', [2], false],
  ['Рентген ОГК при сохранении кашля более 3 недель.', [16], true],
  ['УЗИ ЩЖ через 6 месяцев.', [13], false],
  ['МРТ головного мозга с контрастом по показаниям.', 'нет', false],
  ['Холтер-мониторирование ЭКГ 24 часа.', 'нет', false],
  ['Биохимия крови (АЛТ, АСТ, билирубин) через 2 недели.', [19], false],
  ['Консультация гастроэнтеролога в случае возобновления болей.', [5], true],
  ['ОАК и глюкоза натощак утром.', [6, 7], false],
  ['Контроль сахара крови через месяц.', [7], false],
  ['ЭхоКГ планово через год.', [12], false],
  ['Суточное мониторирование АД на фоне терапии.', [20], false],
  ['Явка к терапевту с результатами в течение двух недель.', [1], false],
];

export function runH8() {
  const log: string[] = [];
  let found = 0, svcOk = 0, svcTotal = 0, falseMatch = 0, noneTotal = 0, condOk = 0;
  H8.forEach(([text, gold, cond], i) => {
    const { steps } = analyzeSteps([{ order: 1, title: 'Рекомендации', fields: [{ key: 'v', type: 'textarea', label: '', required: false, value: text }] }], {
      date: '2032-02-20', specialty: 'Терапевт', title: 'Приём терапевта', services: PRICE,
    });
    const ids = steps.map((s) => s.match?.serviceId).filter((x): x is number => !!x);
    if (steps.length) found++;
    if (gold === 'нет') {
      noneTotal++;
      if (ids.length) {
        falseMatch++;
        log.push(`#${i + 1} ЛОЖНЫЙ ВЫБОР «${text}» → ${steps.map((s) => s.match?.serviceName).join(', ')}`);
      }
    } else {
      for (const g of gold) {
        svcTotal++;
        if (ids.includes(g)) svcOk++;
        else log.push(`#${i + 1} не подобрана услуга ${g} «${text}» → ${steps.length ? steps.map((s) => `${s.match?.serviceName ?? 'нет'}${s.alternatives?.length ? ` (вариантов ${s.alternatives.length})` : ''}`).join(', ') : 'шагов нет'}`);
      }
    }
    if (steps.some((s) => !!s.condition) === cond) condOk++;
    else log.push(`#${i + 1} условие: ожидалось ${cond}, получено ${!cond} «${text}»`);
  });
  return { n: H8.length, found, svcOk, svcTotal, falseMatch, noneTotal, condOk, log };
}

describe('Quality Monitor: набор H8', () => {
  it('замер качества на новых формулировках', () => {
    const r = runH8();
    // Безопасность важнее полноты: ложный выбор услуги, которой нет в прайсе, недопустим.
    expect(r.falseMatch).toBe(0);
    // Нижняя граница первого прогона (15.12): шагов найдено 19 из 20, услуг подобрано 16 из 17, условий верно 18 из 20.
    // Известные промахи: №4 (шаг не найден: «при HbA1c выше 7%»); №12 — условие «по показаниям» движок считает условием
    // (разметка эталона была спорной). Правила под набор не подгонялись.
    expect(r.found).toBeGreaterThanOrEqual(19);
    expect(r.svcOk).toBeGreaterThanOrEqual(16);
    expect(r.condOk).toBeGreaterThanOrEqual(18);
    expect(r.log.filter((l) => l.includes('ЛОЖНЫЙ'))).toEqual([]);
  });
});
