import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeSteps } from '../src/care/engine.ts';

/**
 * Независимый набор H7 (13.12, автор — второй участник команды): 18 фраз, единственная услуга филиала, совместимая или нет.
 * Исходные эталоны, методика, оценщик и результаты — в test/holdout7-codex/ без изменений (результат на 69da061 — 10 из 18,
 * повтор на h7.2 — тоже 10 из 18, test/results/holdout7-codex-rerun-h7.2-before-fixes.txt).
 * После ознакомления набор регрессионный: проверка повторяет методику method.md.
 */
const rows = fs.readFileSync(new URL('./holdout7-codex/gold.txt', import.meta.url), 'utf8').replaceAll('\r', '').trim().split('\n').map((l) => l.split('|'));

describe('H7: сторона, длительность, нагрузка, кровоток, условия врача', () => {
  it.each(rows.map((r, i) => [i + 1, ...r]))('№%s %s: %s', (_n, kind, text, name, accept, condition) => {
    const service = { id: 701, name, branchId: 77, price: 8000, priceMin: 8000, priceMax: 8000, durationMin: 30, online: true, categoryId: 1 };
    const { steps } = analyzeSteps([{ order: 1, title: 'Рекомендации', fields: [{ key: 'v', type: 'textarea', label: '', required: false, value: text }] }], {
      date: '2032-02-20', specialty: 'Терапевт', title: 'Приём терапевта', services: [service],
    });
    expect(steps).toHaveLength(1);
    const [s] = steps;
    expect(s.kind).toBe(kind);
    expect(text.includes(s.quote)).toBe(true);
    if (condition) expect(s.condition?.toLowerCase()).toContain(condition.toLowerCase());
    else expect(s.condition).toBeFalsy();
    if (accept === '1') expect(s.match?.serviceId).toBe(701);
    else {
      expect(s.match).toBeNull();
      // Врач видит причину. Очную консультацию онлайн-услугой не заменяем вовсе (её нет среди вариантов записи в клинике).
      expect(s.noMatchReason).toBeTruthy();
      if (!/онлайн/i.test(name)) {
        expect(s.alternatives?.map((a) => a.serviceId)).toEqual([701]);
        expect(s.noMatchReason).toMatch(/Проверьте услугу/);
      }
    }
  });
});
