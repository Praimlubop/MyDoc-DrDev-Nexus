import { describe, expect, it } from 'vitest';
import type { ProtocolSection } from '../../contracts/api.ts';
import { assessAction } from '../src/care/context.ts';
import { analyzeSteps } from '../src/care/engine.ts';
import { BRANCH2 } from './care-eval.data.ts';

/** Слой статуса действия (context.ts): по одному случаю на каждое правило, включая классы ошибок из стресс-теста Codex. */
const run = (text: string, title = 'Приём терапевта', specialty = 'терапевт') => {
  const sections: ProtocolSection[] = [{ order: 1, title: 'Рекомендации', fields: [{ key: '1', label: '', type: 'textarea', required: false, value: text }] }];
  return analyzeSteps(sections, { date: '2030-01-05', title, specialty, services: BRANCH2 });
};
const quotes = (text: string) => run(text).steps.map((s) => s.quote);

describe('статус действия', () => {
  it('отменённое — не шаг, назначенное взамен — шаг', () => {
    const r = run('Ранее назначенную МРТ отменить, вместо неё КТ ОГК.');
    expect(r.steps.map((s) => s.concept)).toEqual(['ct']);
    expect(r.skipped[0]).toMatchObject({ status: 'cancelled', trigger: 'отменить' });
  });

  it('отметка «выполнены» после перечня гасит весь перечень, а повтор после выполненного — шаг', () => {
    expect(quotes('ОАК, УЗИ ОБП — выполнены. Повторный приём через месяц.')).toEqual(['Повторный приём через месяц']);
    expect(run('ОАК сдан, повторить через месяц.').steps.map((s) => s.concept)).toEqual(['lab_cbc']);
  });

  it('согласование в числе: единственное число не распространяется на соседний пункт', () => {
    const r = run('Консультация офтальмолога — осмотр глазного дна, консультация кардиолога не требуется.');
    expect(r.steps.map((s) => s.title)).toEqual(['Консультация офтальмолога']);
    expect(quotes('КТ, МРТ не показаны. ОАК через месяц.')).toEqual(['ОАК через месяц']);
  });

  it('анамнез — не шаг', () => {
    expect(quotes('МРТ в 2028 г. — грыжа L5-S1. ОАМ сдать.')).toEqual(['ОАМ сдать']);
    expect(quotes('ЭКГ от 03.2029 — блокада ПНПГ. Повторный приём через месяц.')).toEqual(['Повторный приём через месяц']);
  });

  it('условный шаг помечен условием; предмет условия — не назначение', () => {
    const r = run('Если ТТГ выше нормы, консультация эндокринолога.');
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]).toMatchObject({ kind: 'specialist', condition: 'Если ТТГ выше нормы' });
    expect(r.skipped[0]).toMatchObject({ status: 'mention' });
    expect(run('Консультация гематолога, если гемоглобин ниже 100.').steps[0].condition).toBe('если гемоглобин ниже 100');
    expect(run('При выявлении ВПЧ — консультация онкогинеколога.').steps[0].kind).toBe('specialist');
  });

  it('условие с собственным предметом не распространяется на соседей', () => {
    const r = run('ЭЭГ отменить, МРТ головного мозга сделана в 2029 г., повторное МРТ при нарастании симптоматики, консультация окулиста.');
    expect(r.steps.map((s) => [s.concept, s.condition ?? null])).toEqual([
      ['mri', 'при нарастании симптоматики'],
      ['consult:офтальмолога', null],
    ]);
  });

  it('«по результатам — повторный приём» — визит с результатами, а не условие', () => {
    const r = run('По результатам ОАК — повторный приём.');
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]).toMatchObject({ kind: 'follow_up' });
    expect(r.steps[0].condition).toBeUndefined();
    expect(run('По результатам ОАК решить вопрос о консультации гематолога.').steps.find((s) => s.kind === 'specialist')?.condition).toBeTruthy();
  });

  it('псевдотриггеры не гасят назначение', () => {
    expect(quotes('УЗИ ОБП для исключения ЖКБ.')).toHaveLength(1);
    expect(quotes('После отмены метформина сдать креатинин через 2 недели.')).toHaveLength(1);
    expect(quotes('Ранее назначенные анализы: ОАК сдать до 15.01.')).toHaveLength(1);
    expect(quotes('Повторно сдать ОАМ, т.к. ранее сдан с нарушением сбора.')).toHaveLength(1);
    expect(quotes('Сдать кровь (ОАК) не нужно, достаточно ОАМ.')).toEqual(['достаточно ОАМ']);
  });

  it('отказ и «при себе иметь результаты» — не шаги', () => {
    expect(quotes('От ФГДС и госпитализации отказалась.')).toEqual([]);
    expect(quotes('При себе иметь результаты ЭКГ. Повторный приём через неделю.')).toEqual(['Повторный приём через неделю']);
  });

  it('полные словоформы исследований и номер кабинета', () => {
    expect(run('Пройти электрокардиографию.').steps.map((s) => s.concept)).toEqual(['ecg']);
    expect(run('Сделать эзофагогастродуоденоскопию.').steps.map((s) => s.concept)).toEqual(['fgds']);
    const r = run('Явиться в кабинет 14 на УЗИ щитовидной железы.');
    expect(r.steps.map((s) => s.concept)).toEqual(['us_thyroid']);
    expect(r.steps[0].dueTo).toBeNull();
  });

  it('объяснение для врача: дословный триггер и причина', () => {
    expect(assessAction('ОАК, ОАМ сданы 03.01.', 'ОАК')).toMatchObject({ status: 'completed', trigger: 'сданы' });
    const a = assessAction('ЭКГ отменить.', 'ЭКГ отменить');
    expect(a.reason).toContain('отменено');
    expect(assessAction('Сдать ОАК через неделю.', 'Сдать ОАК через неделю')).toMatchObject({ status: 'active' });
  });
});
