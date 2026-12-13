/**
 * Оценщик протоколов, версия 2 (13.12, после первого прогона слепого набора 5).
 *
 * Чем отличается от оценщика наборов 3–5 (v1, в care-holdout4/5.test.ts — не меняется, его результаты остаются как есть):
 * v1 связывает эталонный шаг с ПЕРВЫМ найденным шагом того же типа, у которого совпала хоть одна основа слова. Поэтому
 * «ПСА общий» связывался с шагом «Анализ мочи общий» (общее слово «общий»), а «Прогестерон на 21 день» — с «ФСГ, ЛГ,
 * пролактин на 2–3 день цикла» («день»), и верные отказы движка считались ложными сопоставлениями.
 *
 * v2 связывает шаги по силе совпадения, а не по порядку:
 * 1. Кандидат — шаг того же типа. Оценка: 100, если цитата содержит эталонный фрагмент или наоборот; иначе число общих
 *    основ, не считая служебных и общих слов (общий, анализ, кровь, день, цикл, повторный, консультация…), — минимум 1.
 * 2. Пары выбираются жадно по убыванию оценки по всему протоколу (каждый шаг — не более одного раза).
 * 3. Не нашёлся по цитате — шаг того же типа с той же эталонной услугой (как в v1).
 * Определения метрик те же, что в v1; дополнительно считается знаменатель опасных ошибок — все самостоятельные выборы.
 */
import type { ProtocolSection, Service } from '../../contracts/api.ts';
import type { StepDraft } from '../src/care/engine.ts';

export interface ProtocolCase {
  name: string;
  text: string;
  title?: string;
  specialty?: string;
  conclusion?: string;
  label?: string;
  services?: Service[];
  gold: Array<{ kind: string; serviceId: number | null; ambiguous?: number[]; target?: string | null; cue: string }>;
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
const GENERIC = new Set(['общий', 'общая', 'общие', 'анализ', 'анали', 'крови', 'кровь', 'мочи', 'день', 'дня', 'цикла', 'повто', 'консу', 'прием', 'приём', 'контр', 'через', 'после', 'сдать', 'выпол', 'сделать', 'пройт', 'врача']);
const stems = (s: string) => new Set(norm(s).split(' ').filter((w) => w.length >= 4).map((w) => w.slice(0, 5)).filter((w) => !GENERIC.has(w)));

export function linkScore(quote: string, cue: string): number {
  const q = norm(quote), c = norm(cue);
  if (q.includes(c) || c.includes(q)) return 100;
  const a = stems(quote);
  return [...stems(cue)].filter((w) => a.has(w)).length;
}

export interface V2Result { lines: string[]; log: string[]; numbers: Record<string, number> }

export function evaluateProtocols(cases: ProtocolCase[], extract: (sections: ProtocolSection[], c: ProtocolCase) => StepDraft[]): V2Result {
  let gold = 0, predicted = 0, found = 0, dueChecked = 0, dueOk = 0;
  let single = 0, singleOk = 0, none = 0, noneOk = 0, amb = 0, ambAbstain = 0, ambPicked = 0, falseMatch = 0, selfChosen = 0, emptyTotal = 0, emptyOk = 0;
  const log: string[] = [];
  for (const c of cases) {
    const sections: ProtocolSection[] = [
      ...(c.conclusion ? [{ order: 1, title: 'Заключение', fields: [{ key: '1.0', label: '', type: 'textarea' as const, required: false, value: c.conclusion }] }] : []),
      { order: 2, title: 'Рекомендации', fields: [{ key: '2.0', label: c.label ?? '', type: 'textarea' as const, required: false, value: c.text }] },
    ];
    const steps = extract(sections, c);
    predicted += steps.length;
    gold += c.gold.length;
    if (c.gold.length === 0) { emptyTotal++; if (steps.length === 0) emptyOk++; }
    // Жадное сопоставление по силе совпадения цитаты.
    const pairs: Array<{ g: number; s: number; score: number }> = [];
    c.gold.forEach((g, gi) => steps.forEach((s, si) => { if (s.kind === g.kind) { const score = linkScore(s.quote, g.cue); if (score > 0) pairs.push({ g: gi, s: si, score }); } }));
    pairs.sort((x, y) => y.score - x.score || x.g - y.g || x.s - y.s);
    const gOf = new Map<number, number>(), usedS = new Set<number>();
    for (const p of pairs) if (!gOf.has(p.g) && !usedS.has(p.s)) { gOf.set(p.g, p.s); usedS.add(p.s); }
    c.gold.forEach((g, gi) => {
      if (gOf.has(gi) || g.serviceId === null) return;
      const si = steps.findIndex((s, i) => !usedS.has(i) && s.kind === g.kind && s.match?.serviceId === g.serviceId);
      if (si >= 0) { gOf.set(gi, si); usedS.add(si); }
    });
    c.gold.forEach((g, gi) => {
      const si = gOf.get(gi);
      if (si === undefined) { log.push(`✗ извлечение | ${c.name} | нет ${g.kind} «${g.cue}»`); return; }
      const s = steps[si];
      found++;
      if (g.target !== undefined) {
        dueChecked++;
        const ok = g.target === null ? s.dueTo === null && s.dueFrom === null : (s.dueFrom ?? '0000') <= g.target && g.target <= (s.dueTo ?? '9999') && s.dueTo !== null;
        if (ok) dueOk++; else log.push(`◷ срок | ${c.name} | «${g.cue}»: ${s.dueFrom}..${s.dueTo}, цель ${g.target}`);
      }
      const got = s.match?.serviceId ?? null;
      if (got !== null) selfChosen++;
      if (g.ambiguous) {
        amb++;
        if (got === null && g.ambiguous.every((id) => s.alternatives?.some((a) => a.serviceId === id))) ambAbstain++;
        else { if (got !== null) { ambPicked++; falseMatch++; } log.push(`⚖ неоднозначность | ${c.name} | «${g.cue}»: выбрано ${got}, варианты ${JSON.stringify(s.alternatives?.map((a) => a.serviceId) ?? [])}, ждали отказ из ${JSON.stringify(g.ambiguous)}`); }
      } else if (g.serviceId !== null) {
        single++;
        if (got === g.serviceId) singleOk++;
        else { if (got !== null) falseMatch++; log.push(`$ услуга | ${c.name} | «${g.cue}» (шаг «${s.quote}»): ${got}, ждали ${g.serviceId}`); }
      } else {
        none++;
        if (got === null) noneOk++; else { falseMatch++; log.push(`$ ложное сопоставление | ${c.name} | «${g.cue}» (шаг «${s.quote}»): ${got} (${s.match?.serviceName}), ждали «нет услуги»`); }
      }
    });
    steps.forEach((s, i) => { if (!usedS.has(i)) log.push(`+ лишний | ${c.name} | ${s.kind}/${s.match?.serviceId ?? null} «${s.quote}»`); });
  }
  const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : '—') + `% (${a}/${b})`;
  const p = found / predicted, r = found / gold;
  return {
    lines: [
      `оценщик v2: случаев ${cases.length}, эталон ${gold}, предложено ${predicted}`,
      `ИЗВЛЕЧЕНИЕ: точность ${pct(found, predicted)}, полнота ${pct(found, gold)}, F1 ${((200 * p * r) / (p + r)).toFixed(1)}%, «шагов нет» ${emptyOk}/${emptyTotal}`,
      `СРОКИ (у найденных): ${pct(dueOk, dueChecked)}`,
      `УСЛУГА (у найденных): одна верная ${pct(singleOk, single)}; «нет услуги» ${pct(noneOk, none)}; отказ при неоднозначности ${pct(ambAbstain, amb)} (выбрал сам: ${ambPicked})`,
      `ОПАСНЫЕ: ${pct(falseMatch, selfChosen)} от самостоятельных выборов`,
    ],
    log,
    numbers: { gold, predicted, found, p, r, dueOk, dueChecked, single, singleOk, none, noneOk, amb, ambAbstain, falseMatch, selfChosen },
  };
}
