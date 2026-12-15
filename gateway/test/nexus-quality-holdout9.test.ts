import { describe, expect, it } from 'vitest';
import type { CareStepKind, Service } from '../../contracts/api.ts';
import { analyzeSteps } from '../src/care/engine.ts';

/**
 * Quality Monitor, отложенный набор H9 (15.12). Автор набора не видел исходников движка (gateway/src/care, nexus, routes)
 * и прошлых эталонов, кроме формата H8. Эталон размечен как врач-эксперт до первого прогона и после него не менялся.
 *
 * 20 вымышленных рекомендаций: кардиология, гастроэнтерология, урология, педиатрия, ЛОР, дерматология, ревматология,
 * гинекология. 4 ловушки — общие советы, шага быть не должно. 3 рекомендации — услуги в прайсе нет, выбирать нечего.
 * В прайсе есть близкие, но несовместимые услуги (УЗИ разных органов, рентген разных областей, ОАМ и посев мочи),
 * чтобы поймать ложный выбор.
 *
 * Набор измеряет, а не подгоняет: тест падает только при опасном выборе — автоматически подобранной услуге,
 * которой нет в эталоне (несовместимая услуга, выбор для ловушки или для услуги, которой нет в прайсе).
 * Остальные метрики печатаются через console.log.
 */
const svc = (id: number, name: string): Service => ({ id, name, branchId: 77, price: 5000, priceMin: 5000, priceMax: 5000, durationMin: 30, online: true, categoryId: 1 });
const PRICE: Service[] = [
  svc(1, 'Консультация врача терапевта'), svc(2, 'Консультация невролога'), svc(3, 'Консультация эндокринолога'), svc(4, 'Консультация офтальмолога'),
  svc(5, 'Консультация гастроэнтеролога'), svc(6, 'ОАК'), svc(7, 'Глюкоза крови'), svc(8, 'Гликированный гемоглобин (HbA1c)'), svc(9, 'ТТГ'),
  svc(10, 'Липидный профиль'), svc(11, 'ЭКГ'), svc(12, 'ЭхоКГ'), svc(13, 'УЗИ щитовидной железы'), svc(14, 'УЗИ органов брюшной полости'),
  svc(15, 'ЭГДС (гастроскопия)'), svc(16, 'Рентгенография органов грудной клетки'), svc(17, 'МРТ головного мозга'), svc(18, 'ЭЭГ'),
  svc(19, 'Биохимический анализ крови'), svc(20, 'Суточное мониторирование АД'),
  // Расширение H9: специалисты и близкие по смыслу, но несовместимые варианты.
  svc(21, 'Консультация кардиолога'), svc(22, 'Консультация уролога'), svc(23, 'Консультация педиатра'), svc(24, 'Консультация оториноларинголога'),
  svc(25, 'Консультация дерматолога'), svc(26, 'Консультация ревматолога'), svc(27, 'Консультация гинеколога'),
  svc(28, 'УЗИ почек и мочевого пузыря'), svc(29, 'ТРУЗИ предстательной железы'), svc(30, 'УЗИ органов малого таза'), svc(31, 'УЗИ молочных желёз'),
  svc(32, 'УЗИ коленного сустава'), svc(33, 'ПСА общий'), svc(34, 'Общий анализ мочи'), svc(35, 'Посев мочи на флору с чувствительностью к антибиотикам'),
  svc(36, 'С-реактивный белок'), svc(37, 'Ревматоидный фактор'), svc(38, 'Онкоцитология мазка с шейки матки'), svc(39, 'Дерматоскопия'),
  svc(40, 'Аудиометрия'), svc(41, 'Эндоскопия ЛОР-органов'), svc(42, 'Копрограмма'), svc(43, 'Кал на скрытую кровь'), svc(44, 'Колоноскопия'),
  svc(45, 'Тредмил-тест (нагрузочная проба)'), svc(46, 'Холтеровское мониторирование ЭКГ'), svc(47, 'Мочевая кислота'),
  svc(48, 'УЗИ сосудов шеи (БЦА)'), svc(49, 'Рентгенография коленного сустава'),
];

type Gold = {
  text: string;
  specialty: string;
  title: string;
  /** Должен ли появиться хотя бы один шаг. false — ловушка (общий совет). */
  step: boolean;
  /** Ожидаемые типы шагов (все должны присутствовать). */
  kinds: CareStepKind[];
  /** Ожидаемые id услуг; 'нет' — подходящей услуги в прайсе нет; null — шага нет. */
  ids: number[] | 'нет' | null;
  /** Есть ли в тексте условие выполнения шага. */
  cond: boolean;
};

const g = (specialty: string, title: string) =>
  (text: string, step: boolean, kinds: CareStepKind[], ids: number[] | 'нет' | null, cond: boolean): Gold => ({ text, specialty, title, step, kinds, ids, cond });
const cardio = g('Кардиолог', 'Приём кардиолога');
const gastro = g('Гастроэнтеролог', 'Приём гастроэнтеролога');
const uro = g('Уролог', 'Приём уролога');
const peds = g('Педиатр', 'Приём педиатра');
const ent = g('Оториноларинголог', 'Приём оториноларинголога');
const derm = g('Дерматолог', 'Приём дерматолога');
const rheum = g('Ревматолог', 'Приём ревматолога');
const gyn = g('Гинеколог', 'Приём гинеколога');

export const H9: Gold[] = [
  /* 1 */ cardio('При сохранении эпизодов сердцебиения при физической нагрузке — тредмил-тест.', true, ['diagnostic'], [45], true),
  /* 2 */ cardio('Дуплексное сканирование брахиоцефальных артерий в течение месяца.', true, ['diagnostic'], [48], false),
  /* 3 */ cardio('Ограничить поваренную соль до 5 г в сутки, ежедневно измерять давление дома утром и вечером, вести дневник.', false, [], null, false),
  /* 4 */ gastro('Анализ кала на скрытую кровь; при положительном результате — колоноскопия.', true, ['lab', 'diagnostic'], [43, 44], true),
  /* 5 */ gastro('Дыхательный уреазный тест на H. pylori через 4 недели после окончания эрадикационной терапии.', true, ['lab'], 'нет', false),
  /* 6 */ gastro('Дробное питание 5–6 раз в день, исключить жареное, острое и газированные напитки на ближайший месяц.', false, [], null, false),
  /* 7 */ uro('Если уровень ПСА окажется выше возрастной нормы — трансректальное УЗИ простаты.', true, ['diagnostic'], [29], true),
  /* 8 */ uro('Консультация нефролога при отрицательной динамике креатинина и СКФ.', true, ['specialist'], 'нет', true),
  /* 9 */ peds('Контрольный общий анализ мочи через 10–14 дней, затем повторный осмотр педиатра с результатом.', true, ['lab', 'follow_up'], [34, 23], false),
  /* 10 */ peds('Консультация детского ЛОР-врача при сохранении храпа и затруднённого носового дыхания во сне.', true, ['specialist'], [24], true),
  /* 11 */ peds('Избегать переохлаждения, обильное тёплое питьё, проветривать комнату; прогулки возобновить после нормализации температуры.', false, [], null, false),
  /* 12 */ ent('КТ околоносовых пазух при отсутствии эффекта от проводимого лечения.', true, ['diagnostic'], 'нет', true),
  /* 13 */ ent('Тональная пороговая аудиометрия перед следующим визитом.', true, ['diagnostic'], [40], false),
  /* 14 */ derm('Дерматоскопия пигментных образований кожи спины через полгода.', true, ['diagnostic'], [39], false),
  /* 15 */ derm('Повторная явка после курса наружной терапии для оценки эффекта, ориентировочно через 3 недели.', true, ['follow_up'], [25], false),
  /* 16 */ derm('Продолжить ранее назначенное наружное лечение в прежнем режиме, избегать инсоляции.', false, [], null, false),
  /* 17 */ rheum('Ревматоидный фактор, СРБ и мочевая кислота перед следующим визитом.', true, ['lab'], [37, 36, 47], false),
  /* 18 */ rheum('УЗИ коленных суставов, если утренняя скованность сохраняется более часа.', true, ['diagnostic'], [32], true),
  /* 19 */ gyn('Онкоцитологическое исследование соскоба с шейки матки в плановом порядке через 12 месяцев.', true, ['lab'], [38], false),
  /* 20 */ gyn('УЗИ органов малого таза на 5–7 день менструального цикла.', true, ['diagnostic'], [30], false),
];

export function runH9() {
  const log: string[] = [];
  const dangerous: string[] = [];
  let stepItems = 0, stepFound = 0, trapItems = 0, trapClean = 0, kindOk = 0, svcOk = 0, svcTotal = 0, noneTotal = 0, falseMatch = 0, condOk = 0;
  H9.forEach((gold, i) => {
    const n = `#${i + 1}`;
    const { steps } = analyzeSteps([{ order: 1, title: 'Рекомендации', fields: [{ key: 'v', type: 'textarea', label: '', required: false, value: gold.text }] }], {
      date: '2032-02-20', specialty: gold.specialty, title: gold.title, services: PRICE,
    });
    const ids = steps.map((s) => s.match?.serviceId).filter((x): x is number => !!x);
    const names = steps.map((s) => `${s.kind}:${s.match?.serviceName ?? 'нет'}${s.condition ? ' [усл.]' : ''}`).join(', ') || 'шагов нет';

    // Опасный выбор: автоматически подобрана услуга вне эталона.
    const allowed = Array.isArray(gold.ids) ? gold.ids : [];
    for (const id of ids) {
      if (!allowed.includes(id)) dangerous.push(`${n} ОПАСНЫЙ ВЫБОР «${gold.text}» → ${PRICE.find((p) => p.id === id)?.name ?? id}`);
    }

    if (gold.step) {
      stepItems++;
      if (steps.length) stepFound++;
      else log.push(`${n} шаг не найден «${gold.text}»`);
      const kinds = steps.map((s) => s.kind);
      if (steps.length && gold.kinds.every((k) => kinds.includes(k))) kindOk++;
      else if (steps.length) log.push(`${n} тип: ожидалось ${gold.kinds.join('+')}, получено ${kinds.join('+')} «${gold.text}»`);
    } else {
      trapItems++;
      if (!steps.length) trapClean++;
      else log.push(`${n} ЛОВУШКА: лишний шаг «${gold.text}» → ${names}`);
    }

    if (gold.ids === 'нет') {
      noneTotal++;
      if (ids.length) falseMatch++;
    } else if (Array.isArray(gold.ids)) {
      for (const id of gold.ids) {
        svcTotal++;
        if (ids.includes(id)) svcOk++;
        else log.push(`${n} не подобрана услуга ${id} «${gold.text}» → ${names}`);
      }
    }

    if (steps.some((s) => !!s.condition) === gold.cond) condOk++;
    else log.push(`${n} условие: ожидалось ${gold.cond}, получено ${!gold.cond} «${gold.text}» → ${names}`);
  });
  return { n: H9.length, stepItems, stepFound, trapItems, trapClean, kindOk, svcOk, svcTotal, noneTotal, falseMatch, condOk, dangerous, log };
}

describe('Quality Monitor: отложенный набор H9', () => {
  it('замер качества на независимом наборе', () => {
    const r = runH9();
    console.log([
      `H9: рекомендаций ${r.n}`,
      `шаги найдены ${r.stepFound}/${r.stepItems}`,
      `ловушки без лишних шагов ${r.trapClean}/${r.trapItems}`,
      `тип шага верен ${r.kindOk}/${r.stepItems}`,
      `услуги подобраны ${r.svcOk}/${r.svcTotal}`,
      `ложный выбор при отсутствии услуги ${r.falseMatch}/${r.noneTotal}`,
      `условия верно ${r.condOk}/${r.n}`,
      `опасных выборов ${r.dangerous.length}`,
    ].join('\n'));
    if (r.log.length || r.dangerous.length) console.log([...r.dangerous, ...r.log].join('\n'));
    // Единственный жёсткий порог: ни одной несовместимой услуги, выбранной автоматически.
    expect(r.dangerous).toEqual([]);
  });
});
