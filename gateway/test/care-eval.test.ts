import { describe, expect, it } from 'vitest';
import type { ProtocolSection } from '../../contracts/api.ts';
import { extractSteps } from '../src/care/engine.ts';
import { BRANCH2, EVAL } from './care-eval.data.ts';

/** Оценка разбора рекомендаций на размеченном наборе: точность, полнота, срок. */
describe('шаги после приёма: оценка на размеченном наборе', () => {
  it('точность и полнота не ниже порога', () => {
    let tp = 0, predicted = 0, gold = 0, dueChecked = 0, dueOk = 0;
    const misses: string[] = [];
    for (const c of EVAL) {
      const sections: ProtocolSection[] = [
        ...(c.conclusion ? [{ order: 1, title: 'Заключение', fields: [{ key: '1.0', label: '', type: 'textarea' as const, required: false, value: c.conclusion }] }] : []),
        { order: 2, title: 'Рекомендации', fields: [{ key: '2.0', label: c.label ?? '', type: 'textarea' as const, required: false, value: c.text }] },
      ];
      const steps = extractSteps(sections, { date: '2030-01-05', title: c.title ?? 'Приём', specialty: c.specialty, services: c.services ?? BRANCH2 });
      predicted += steps.length;
      gold += c.gold.length;
      const left = [...steps];
      for (const g of c.gold) {
        const i = left.findIndex((s) => s.kind === g.kind && (s.match?.serviceId ?? null) === g.serviceId);
        if (i < 0) { misses.push(`${c.name}: нет ${g.kind}/${g.serviceId}`); continue; }
        tp++;
        const s = left.splice(i, 1)[0];
        if (g.dueFrom !== undefined || g.dueTo !== undefined) {
          dueChecked++;
          if ((g.dueFrom === undefined || s.dueFrom === g.dueFrom) && (g.dueTo === undefined || s.dueTo === g.dueTo)) dueOk++;
          else misses.push(`${c.name}: срок ${s.dueFrom}..${s.dueTo}, ожидали ${g.dueFrom}..${g.dueTo}`);
        }
      }
      for (const s of left) misses.push(`${c.name}: лишний ${s.kind} «${s.quote}»`);
    }
    const precision = tp / predicted, recall = tp / gold, due = dueOk / dueChecked;
    console.log(`care-eval: случаев ${EVAL.length}, шагов эталона ${gold}, найдено ${predicted}, верно ${tp}; точность ${(precision * 100).toFixed(1)}%, полнота ${(recall * 100).toFixed(1)}%, срок ${dueOk}/${dueChecked}`);
    if (misses.length) console.log(misses.join('\n'));
    expect(precision).toBeGreaterThanOrEqual(0.9);
    expect(recall).toBeGreaterThanOrEqual(0.9);
    expect(due).toBeGreaterThanOrEqual(0.9);
  });
});

describe('тексты шагов для врача', () => {
  it('срок не попадает в название, у обрывка списка цитата — весь пункт', async () => {
    const { stripDue } = await import('../src/care/engine.ts');
    expect(stripDue('БХС (глюкоза, холестерин) в течение недели.')).toBe('БХС (глюкоза, холестерин)');
    expect(stripDue('Т4 свободный до 20.01.2030')).toBe('Т4 свободный');
    const steps = extractSteps(
      [{ order: 1, title: 'РЕКОМЕНДОВАНО', fields: [{ key: '1', label: '', type: 'textarea', required: false, value: 'УЗИ ОБП, почек.\nЭКГ.' }] }],
      { date: '2030-01-05', title: 'Прием врача терапевта', specialty: 'Терапевт', services: BRANCH2 },
    );
    const kidney = steps.find((s) => s.title === 'УЗИ почек');
    expect(kidney?.quote).toBe('УЗИ ОБП, почек');
    expect(steps.find((s) => s.title === 'ЭКГ')?.quote).toBe('ЭКГ');
  });
});
