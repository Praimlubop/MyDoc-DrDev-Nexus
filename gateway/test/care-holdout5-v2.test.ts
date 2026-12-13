import { describe, expect, it } from 'vitest';
import { extractSteps } from '../src/care/engine.ts';
import { HOLDOUT5 } from './care-holdout5.data.ts';
import { evaluateProtocols } from './care-protocol-eval-v2.ts';

/** Слепой набор 5, оценщик v2 (care-protocol-eval-v2.ts). Результаты v1 — в test/results/holdout5-*.txt, не меняются. */
describe('слепой набор 5, оценщик v2', () => {
  it('извлечение, сроки, услуга, опасные ошибки', () => {
    const res = evaluateProtocols(HOLDOUT5, (sections, c) => extractSteps(sections, { date: '2030-01-05', title: c.title ?? 'Приём', specialty: c.specialty, services: c.services! }));
    console.log([...res.lines, ...res.log].join('\n'));
    const n = res.numbers;
    expect(n.p).toBeGreaterThanOrEqual(0.95);
    expect(n.r).toBeGreaterThanOrEqual(0.95);
    expect(n.falseMatch).toBe(0);
  });
});
