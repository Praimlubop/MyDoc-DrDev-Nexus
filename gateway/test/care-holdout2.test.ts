import { describe, expect, it } from 'vitest';
import type { ProtocolSection } from '../../contracts/api.ts';
import { extractSteps } from '../src/care/engine.ts';
import { BRANCH2 } from './care-eval.data.ts';
import { HOLDOUT2 as HOLDOUT } from './care-holdout2.data.ts';

/**
 * Независимая проверка на слепом наборе: случаи написаны отдельно, без доступа к коду движка и к dev-набору.
 * Срок засчитываем, если целевая дата эталона попадает в окно шага (или оба без срока).
 * Порог не ставим: это замер, а не регрессионный тест. Результат первого прогона записан в docs/AI_EVALUATION.md.
 */
describe('шаги после приёма: слепой набор 2', () => {
  it('замер точности, полноты и сроков', () => {
    let tp = 0, predicted = 0, gold = 0, dueChecked = 0, dueOk = 0, emptyOk = 0, emptyTotal = 0;
    const misses: string[] = [];
    for (const c of HOLDOUT) {
      const sections: ProtocolSection[] = [
        ...(c.conclusion ? [{ order: 1, title: 'Заключение', fields: [{ key: '1.0', label: '', type: 'textarea' as const, required: false, value: c.conclusion }] }] : []),
        { order: 2, title: 'Рекомендации', fields: [{ key: '2.0', label: c.label ?? '', type: 'textarea' as const, required: false, value: c.text }] },
      ];
      const steps = extractSteps(sections, { date: '2030-01-05', title: c.title ?? 'Приём', specialty: c.specialty, services: c.services ?? BRANCH2 });
      predicted += steps.length;
      gold += c.gold.length;
      if (c.gold.length === 0) { emptyTotal++; if (steps.length === 0) emptyOk++; }
      const left = [...steps];
      for (const g of c.gold) {
        const i = left.findIndex((s) => s.kind === g.kind && (s.match?.serviceId ?? null) === g.serviceId);
        if (i < 0) { misses.push(`✗ ${c.name}: нет ${g.kind}/${g.serviceId}`); continue; }
        tp++;
        const s = left.splice(i, 1)[0];
        if (g.target !== undefined) {
          dueChecked++;
          const ok = g.target === null ? !s.dueFrom && !s.dueTo : (!s.dueFrom || s.dueFrom <= g.target) && !!s.dueTo && g.target <= s.dueTo;
          if (ok) dueOk++;
          else misses.push(`◷ ${c.name}: срок ${s.dueFrom}..${s.dueTo}, цель ${g.target}`);
        }
      }
      for (const s of left) misses.push(`+ ${c.name}: лишний ${s.kind}/${s.match?.serviceId ?? null} «${s.quote}»`);
    }
    const p = tp / predicted, r = tp / gold;
    console.log(`holdout2: случаев ${HOLDOUT.length}, эталон ${gold}, найдено ${predicted}, верно ${tp}; точность ${(p * 100).toFixed(1)}%, полнота ${(r * 100).toFixed(1)}%, F1 ${((2 * p * r) / (p + r) * 100).toFixed(1)}%, срок ${dueOk}/${dueChecked}, пустые ${emptyOk}/${emptyTotal}`);
    console.log(misses.join('\n'));
    // Набор уже разобран (не слепой): держим как защиту от регрессий. Честная оценка — первый прогон в docs/AI_EVALUATION.md.
    expect(p).toBeGreaterThanOrEqual(0.95);
    expect(r).toBeGreaterThanOrEqual(0.95);
    expect(gold).toBeGreaterThan(0);
  });
});
