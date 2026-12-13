import { describe, expect, it } from 'vitest';
import { analyzeSteps } from '../src/care/engine.ts';
import { evaluate } from './care-status.eval.ts';

/**
 * Набор статусов действия (care-status.data.ts): отменено, выполнено, анамнез, условно, отрицание и отказ, псевдотриггеры,
 * несколько статусов в одном предложении, словоформы и помехи.
 *
 * Набор написан независимым агентом без доступа к движку и прежним наборам. Движок зафиксирован до первого прогона
 * (rules-2026.12.13-h5-context, хеши — в docs/AI_EVALUATION.md). Первый прогон — gateway/test/results/status-first-run.txt,
 * прежний движок h4 на том же наборе — status-baseline-h4.txt.
 *
 * ЧЕСТНЫЕ ЦИФРЫ — ТОЛЬКО ПЕРВЫЙ ПРОГОН (h5): точность 92,6%, полнота 88,1%, F1 90,3%; условных помечено 87,5%;
 * не-шагов стало шагами 12,3% (8/65); верно объяснено 76,9%. У h4: F1 86,4%, утечек 32,3%, условий 0%.
 * После первого прогона исправлены системные причины (согласование в числе, область условия, анамнез «от 2028 г.»,
 * «показаний нет», отсылка «повторить»), с тех пор набор регрессионный: пороги держат от отката.
 */
describe('статус действия: набор care-status', () => {
  it('не теряет отменённое, выполненное, анамнез и условия (регрессия)', () => {
    const r = evaluate(analyzeSteps);
    console.log(r.summary.join('\n'));
    expect(r.nonLeaked).toBe(0);
    expect(r.plainFalseCond).toBe(0);
    expect(r.condOk).toBe(r.condGold);
    expect(r.precision).toBeGreaterThanOrEqual(0.99);
    expect(r.recall).toBeGreaterThanOrEqual(0.95);
    expect(r.nonExplained / r.non).toBeGreaterThanOrEqual(0.85);
  });
});
