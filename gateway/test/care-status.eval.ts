/**
 * Оценка слоя статуса действия на слепом наборе care-status.data.ts.
 * Вынесена отдельно, чтобы тем же кодом мерить и текущий движок, и прежнюю версию (для сравнения «до / после»).
 *
 * Что считаем:
 * - извлечение: точность, полнота, F1 (шаг найден, если совпали тип и цитата, как в слепых наборах 3–4);
 * - условность: условный шаг помечен условием; безусловный — не помечен (ложное условие);
 * - ошибки статуса: действие из nonSteps (отменено, выполнено, анамнез, отрицание, отказ) стало шагом;
 * - объяснимость: для nonSteps в списке «не стало шагом» есть фрагмент с верной причиной.
 */
import type { CareStepKind, ProtocolSection, Service } from '../../contracts/api.ts';
import { BRANCH2 } from './care-eval.data.ts';
import { STATUS_PROTOCOL_DATE, STATUS_SET, type StatusCase } from './care-status.data.ts';

interface Draft { kind: CareStepKind; quote: string; condition?: string }
interface Skipped { quote: string; status: string }
export type Analyze = (sections: ProtocolSection[], ctx: { date: string; title: string; specialty?: string; services: Service[] }) => { steps: Draft[]; skipped?: Skipped[] };

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
const stems = (s: string) => new Set(norm(s).split(' ').filter((w) => w.length >= 4).map((w) => w.slice(0, 5)));
export function overlaps(quote: string, cue: string): boolean {
  const q = norm(quote), c = norm(cue);
  if (!q || !c) return false;
  if (q.includes(c) || c.includes(q)) return true;
  const a = stems(quote);
  return [...stems(cue)].some((w) => a.has(w));
}
/** Строже для nonSteps: цитата шага должна содержать сам фрагмент, иначе «ОАК сдать» совпал бы с «ОАК сдан». */
const contains = (quote: string, cue: string) => {
  const q = norm(quote), c = norm(cue);
  return q.includes(c) || c.includes(q);
};

const OK_STATUS: Record<string, string[]> = {
  cancelled: ['cancelled'],
  completed: ['completed', 'finding'],
  historical: ['historical', 'completed'],
  negated: ['negated', 'optional'],
  refused: ['refused'],
};

export function evaluate(analyze: Analyze, cases: StatusCase[] = STATUS_SET) {
  let gold = 0, predicted = 0, found = 0;
  let condGold = 0, condOk = 0, plainGold = 0, plainFalseCond = 0;
  let non = 0, nonLeaked = 0, nonExplained = 0;
  const log: string[] = [];
  const byCat: Record<string, { gold: number; found: number; predicted: number; non: number; leaked: number }> = {};
  for (const c of cases) {
    const cat = c.name.slice(0, 2);
    const k = (byCat[cat] ??= { gold: 0, found: 0, predicted: 0, non: 0, leaked: 0 });
    const sections: ProtocolSection[] = [{ order: 1, title: 'Рекомендации', fields: [{ key: '1', label: '', type: 'textarea', required: false, value: c.text }] }];
    const { steps, skipped = [] } = analyze(sections, { date: STATUS_PROTOCOL_DATE, title: c.title ?? 'Приём', specialty: c.specialty, services: c.services ?? BRANCH2 });
    predicted += steps.length;
    k.predicted += steps.length;
    gold += c.gold.length;
    k.gold += c.gold.length;
    const left = [...steps];
    for (const g of c.gold) {
      const i = left.findIndex((s) => s.kind === g.kind && overlaps(s.quote, g.cue));
      if (i < 0) {
        log.push(`✗ пропуск | ${c.name.slice(0, 60)} | нет ${g.kind} «${g.cue}»`);
        continue;
      }
      const s = left.splice(i, 1)[0];
      found++;
      k.found++;
      if (g.condition) {
        condGold++;
        if (s.condition) condOk++;
        else log.push(`? условие потеряно | ${c.name.slice(0, 60)} | «${g.cue}»`);
      } else {
        plainGold++;
        if (s.condition) {
          plainFalseCond++;
          log.push(`? ложное условие | ${c.name.slice(0, 60)} | «${g.cue}» ← «${s.condition}»`);
        }
      }
    }
    for (const n of c.nonSteps) {
      non++;
      k.non++;
      const leaked = steps.find((s) => contains(s.quote, n.cue) && !c.gold.some((g) => overlaps(s.quote, g.cue)));
      if (leaked) {
        nonLeaked++;
        k.leaked++;
        log.push(`! статус ${n.status} стал шагом | ${c.name.slice(0, 60)} | «${n.cue}» → ${leaked.kind} «${leaked.quote}»`);
        continue;
      }
      const why = skipped.find((x) => overlaps(x.quote, n.cue));
      if (why && OK_STATUS[n.status]?.includes(why.status)) nonExplained++;
    }
    for (const s of left) log.push(`+ лишний | ${c.name.slice(0, 60)} | ${s.kind} «${s.quote}»${s.condition ? ` [если: ${s.condition}]` : ''}`);
  }
  const p = predicted ? found / predicted : 0, r = gold ? found / gold : 0;
  const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : '—') + `% (${a}/${b})`;
  const summary = [
    `status-set: случаев ${cases.length}, эталон ${gold}, предложено ${predicted}`,
    `ИЗВЛЕЧЕНИЕ: точность ${pct(found, predicted)}, полнота ${pct(found, gold)}, F1 ${(p + r ? (200 * p * r) / (p + r) : 0).toFixed(1)}%`,
    `УСЛОВИЯ: условных помечено ${pct(condOk, condGold)}, ложное условие у безусловных ${pct(plainFalseCond, plainGold)}`,
    `СТАТУС: не-шагов стало шагами ${pct(nonLeaked, non)}, верно объяснено ${pct(nonExplained, non)}`,
    `ПО КАТЕГОРИЯМ: ${Object.entries(byCat).map(([cat, v]) => `${cat} найдено ${v.found}/${v.gold}, предложено ${v.predicted}, утечек ${v.leaked}/${v.non}`).join('; ')}`,
  ];
  return { gold, predicted, found, precision: p, recall: r, condGold, condOk, plainGold, plainFalseCond, non, nonLeaked, nonExplained, summary, log };
}
