import { describe, expect, it } from 'vitest';
import { linkSteps } from '../src/care/dependencies.ts';

const step = (id: string, kind: string, quote: string, extra: Record<string, unknown> = {}) =>
  ({ id, kind, quote, title: quote, protocolId: 'p1', status: 'suggested', ...extra }) as any;

describe('Nexus Dependencies — порядок только из слов врача', () => {
  it('приём с результатами анализов ждёт анализов, но не УЗИ', () => {
    const out = linkSteps([
      step('a', 'lab', 'Общий анализ крови'),
      step('b', 'diagnostic', 'УЗИ органов брюшной полости'),
      step('c', 'follow_up', 'Повторный приём терапевта через 2 недели с результатами анализов'),
    ]);
    expect(out[2].after).toEqual({ stepIds: ['a'], titles: ['Общий анализ крови'], because: 'с результатами анализов' });
    expect(out[0].after).toBeUndefined();
  });

  it('«по результатам обследования» — ждёт исследований; «анализов и УЗИ» — обоих видов', () => {
    const base = [step('a', 'lab', 'ОАК'), step('b', 'diagnostic', 'УЗИ почек')];
    expect(linkSteps([...base, step('c', 'specialist', 'Консультация уролога по результатам обследования')])[2].after.stepIds).toEqual(['b']);
    expect(linkSteps([...base, step('c', 'follow_up', 'Явка с результатами анализов и УЗИ')])[2].after.stepIds).toEqual(['a', 'b']);
  });

  it('без прямой ссылки на результаты порядок не придумываем', () => {
    const out = linkSteps([step('a', 'lab', 'ОАК'), step('c', 'follow_up', 'Повторный приём через 2 недели')]);
    expect(out[1].after).toBeUndefined();
  });

  it('условные, отклонённые и шаги других протоколов не становятся обязательными предшественниками', () => {
    const out = linkSteps([
      step('a', 'lab', 'ОАК', { condition: 'Если сохранится температура' }),
      step('b', 'lab', 'ОАМ', { status: 'dismissed' }),
      step('x', 'lab', 'Глюкоза', { protocolId: 'p2' }),
      step('c', 'follow_up', 'Повторный приём с результатами анализов'),
    ]);
    expect(out[3].after).toBeUndefined();
  });
});
