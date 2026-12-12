import { describe, expect, it } from 'vitest';
import type { ProtocolSection } from '../../contracts/api.ts';
import { extractSteps, type StepDraft } from '../src/care/engine.ts';
import { BRANCH2 } from './care-eval.data.ts';
import { HOLDOUT3 } from './care-holdout3.data.ts';

/**
 * Слепой набор-3: раздельная оценка трёх задач.
 * 1. Извлечение — найден ли шаг (тип совпал, цитата пересекается с фрагментом эталона), независимо от услуги и срока.
 * 2. Сроки — для найденных шагов: целевая дата внутри окна шага (или оба без срока).
 * 3. Подбор услуги — для найденных шагов: верная услуга; «нет услуги» там, где её нет; отказ с вариантами там, где подходят несколько.
 *    Отдельно считаем ложные сопоставления — услуга выбрана, а эталон говорит «другая» или «нет».
 * Первый прогон (до правок) записан в docs/AI_EVALUATION.md. После разбора набор стал рабочим: держим пороги от регрессий.
 */
const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
const stems = (s: string) => new Set(norm(s).split(' ').filter((w) => w.length >= 4).map((w) => w.slice(0, 5)));
function overlaps(quote: string, cue: string): boolean {
  const q = norm(quote), c = norm(cue);
  if (q.includes(c) || c.includes(q)) return true;
  const a = stems(quote);
  return [...stems(cue)].some((w) => a.has(w));
}

describe('шаги после приёма: слепой набор 3', () => {
  it('замер: извлечение, сроки, подбор услуги', () => {
    let gold = 0, predicted = 0, found = 0;
    let dueChecked = 0, dueOk = 0;
    let svcSingle = 0, svcSingleOk = 0, svcNone = 0, svcNoneOk = 0, amb = 0, ambAbstain = 0, ambPicked = 0, falseMatch = 0, emptyTotal = 0, emptyOk = 0;
    const log: string[] = [];
    for (const c of HOLDOUT3) {
      const sections: ProtocolSection[] = [
        ...(c.conclusion ? [{ order: 1, title: 'Заключение', fields: [{ key: '1.0', label: '', type: 'textarea' as const, required: false, value: c.conclusion }] }] : []),
        { order: 2, title: 'Рекомендации', fields: [{ key: '2.0', label: c.label ?? '', type: 'textarea' as const, required: false, value: c.text }] },
      ];
      const steps = extractSteps(sections, { date: '2030-01-05', title: c.title ?? 'Приём', specialty: c.specialty, services: c.services ?? BRANCH2 });
      predicted += steps.length;
      gold += c.gold.length;
      if (c.gold.length === 0) { emptyTotal++; if (steps.length === 0) emptyOk++; }
      const left: StepDraft[] = [...steps];
      for (const g of c.gold) {
        // Сначала шаг того же типа с пересечением цитаты, потом — того же типа и той же услуги.
        let i = left.findIndex((s) => s.kind === g.kind && overlaps(s.quote, g.cue));
        if (i < 0 && g.serviceId !== null) i = left.findIndex((s) => s.kind === g.kind && s.match?.serviceId === g.serviceId);
        if (i < 0) { log.push(`✗ извлечение | ${c.name.slice(0, 70)} | нет ${g.kind} «${g.cue}»`); continue; }
        const s = left.splice(i, 1)[0];
        found++;
        if (g.target !== undefined) {
          dueChecked++;
          const ok = g.target === null ? s.dueTo === null && s.dueFrom === null : (s.dueFrom ?? '0000') <= g.target && g.target <= (s.dueTo ?? '9999') && s.dueTo !== null;
          if (ok) dueOk++;
          else log.push(`◷ срок | ${c.name.slice(0, 70)} | «${g.cue}»: ${s.dueFrom}..${s.dueTo}, цель ${g.target}`);
        }
        const got = s.match?.serviceId ?? null;
        if (g.ambiguous) {
          amb++;
          if (got === null && g.ambiguous.every((id) => s.alternatives?.some((a) => a.serviceId === id))) ambAbstain++;
          else {
            if (got !== null) ambPicked++;
            log.push(`⚖ неоднозначность | ${c.name.slice(0, 70)} | «${g.cue}»: выбрано ${got}, варианты ${JSON.stringify(s.alternatives?.map((a) => a.serviceId) ?? [])}, ждали отказ из ${JSON.stringify(g.ambiguous)}`);
          }
        } else if (g.serviceId !== null) {
          svcSingle++;
          if (got === g.serviceId) svcSingleOk++;
          else {
            if (got !== null) falseMatch++;
            log.push(`$ услуга | ${c.name.slice(0, 70)} | «${g.cue}»: ${got}, ждали ${g.serviceId}`);
          }
        } else {
          svcNone++;
          if (got === null) svcNoneOk++;
          else { falseMatch++; log.push(`$ ложное сопоставление | ${c.name.slice(0, 70)} | «${g.cue}»: ${got} (${s.match?.serviceName}), ждали «нет услуги»`); }
        }
      }
      for (const s of left) log.push(`+ лишний | ${c.name.slice(0, 70)} | ${s.kind}/${s.match?.serviceId ?? null} «${s.quote}»`);
    }
    const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : '—') + `% (${a}/${b})`;
    const p = found / predicted, r = found / gold;
    console.log(
      [
        `holdout3: случаев ${HOLDOUT3.length}, эталон ${gold}, предложено ${predicted}`,
        `ИЗВЛЕЧЕНИЕ: точность ${pct(found, predicted)}, полнота ${pct(found, gold)}, F1 ${((200 * p * r) / (p + r)).toFixed(1)}%, «шагов нет» ${emptyOk}/${emptyTotal}`,
        `СРОКИ (у найденных): ${pct(dueOk, dueChecked)}`,
        `УСЛУГА (у найденных): одна верная ${pct(svcSingleOk, svcSingle)}; «нет услуги» ${pct(svcNoneOk, svcNone)}; отказ при неоднозначности ${pct(ambAbstain, amb)} (выбрал сам: ${ambPicked}); ложных сопоставлений ${falseMatch}`,
      ].join('\n'),
    );
    console.log(log.join('\n'));
    expect(p).toBeGreaterThanOrEqual(0.95);
    expect(r).toBeGreaterThanOrEqual(0.93);
    expect(falseMatch).toBeLessThanOrEqual(1);
    expect(ambAbstain / amb).toBeGreaterThanOrEqual(0.8);
  });
});
