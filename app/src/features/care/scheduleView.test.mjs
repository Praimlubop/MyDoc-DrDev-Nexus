import { test } from 'node:test';
import assert from 'node:assert/strict';
import { almatyTime, dayHeading, groupByDay, knownReason, partialPollDelay, splitMinutes, summarize } from './scheduleView.ts';

const visit = (over) => ({ stepId: 's1', title: 'Анализ', serviceId: 1, serviceName: 'Общий анализ крови', branchId: 2, doctorId: 7,
  doctorName: 'Синтетический Врач', day: '2026-12-16', timeFrom: '09:00', timeTo: '09:20', durationMin: 20, ...over });
const variant = (visits) => ({ key: 'fastest', title: 'Быстрее', visits, trips: 0, firstDay: '2026-12-16', lastDay: '2026-12-16', notes: [] });

test('сводка: визиты, дни, время в клинике и стоимость', () => {
  const v = variant([visit({}), visit({ stepId: 's2', serviceId: 2, day: '2026-12-18', timeFrom: '10:00', timeTo: '10:40', durationMin: 40 }),
    visit({ stepId: 's3', serviceId: 2, day: '2026-12-18', timeFrom: '11:00', timeTo: '11:30', durationMin: 30 })]);
  const prices = new Map([[1, { min: 3000, max: 3000 }], [2, { min: 5000, max: 5000 }]]);
  const s = summarize(v, prices);
  assert.deepEqual([s.visits, s.trips, s.firstDay, s.lastDay, s.totalMin], [3, 2, '2026-12-16', '2026-12-18', 90]);
  assert.deepEqual(s.price, { amount: 13000, from: false });
});

test('цена: нет цены у одного визита - сумму не показываем; диапазон - «от»', () => {
  const v = variant([visit({}), visit({ stepId: 's2', serviceId: 9 })]);
  assert.equal(summarize(v, new Map([[1, { min: 100, max: 100 }]])).price, null);
  assert.deepEqual(summarize(variant([visit({})]), new Map([[1, { min: 100, max: 200 }]])).price, { amount: 100, from: true });
  assert.equal(summarize(variant([]), new Map()).price, null);
});

test('группировка по дням упорядочивает дни и время', () => {
  const groups = groupByDay([visit({ day: '2026-12-18', timeFrom: '11:00' }), visit({ stepId: 'b', day: '2026-12-16', timeFrom: '12:00' }),
    visit({ stepId: 'c', day: '2026-12-16', timeFrom: '09:00' })]);
  assert.deepEqual(groups.map(g => [g.day, g.visits.map(x => x.timeFrom)]), [['2026-12-16', ['09:00', '12:00']], ['2026-12-18', ['11:00']]]);
});

test('даты на русском и казахском; неверная дата не ломает экран', () => {
  assert.match(dayHeading('2026-12-16', 'ru'), /среда, 16 декабря/);
  assert.equal(dayHeading('2026-12-16', 'kk'), 'сәрсенбі, 16 желтоқсан');
  assert.equal(dayHeading('2026-02-31', 'ru'), '2026-02-31');
});

test('минуты и время расчёта по UTC+5', () => {
  assert.deepEqual(splitMinutes(135), { hours: 2, minutes: 15 });
  assert.equal(almatyTime('2026-12-15T09:05:00Z'), '14:05');
  assert.equal(almatyTime('мусор'), '');
});

test('опрос частичного плана: не больше 6 повторов и только при partial', () => {
  assert.equal(partialPollDelay(undefined, 1), false);
  assert.equal(partialPollDelay(false, 1), false);
  assert.equal(partialPollDelay(true, 0), false);
  assert.equal(partialPollDelay(true, 1), 4000);
  assert.equal(partialPollDelay(true, 6), 4000);
  assert.equal(partialPollDelay(true, 7), false);
});

test('известные причины пропуска', () => {
  assert.equal(knownReason('clinical_condition'), true);
  assert.equal(knownReason('new_reason'), false);
});
