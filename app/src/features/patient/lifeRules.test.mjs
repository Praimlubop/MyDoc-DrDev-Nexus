import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRequiredStep, optionalStep, readIds, stepNeedsReview, upcomingAppointments } from './lifeRules.ts';
import { languageFromStored, patientDate, patientText } from './patientLanguage.ts';

const owner = { tenantId: 'synthetic', branchId: 2, patientId: 17 };
const step = { ...owner, id: 'control', status: 'confirmed', quote: 'Контрольный приём',
  dueFrom: null, dueTo: '2026-12-20', match: { branchId: 2, serviceId: 4 } };

test('Главная не предлагает условный, уже записанный, чужой или скрытый шаг', () => {
  const conditional = { ...step, id: 'conditional', status: 'overdue', condition: 'При сохранении жалоб' };
  assert.equal(optionalStep(conditional), true);
  const irrelevant = [conditional, { ...step, status: 'booked' }, { ...step, appointmentId: 2 },
    { ...step, status: 'suggested' }, { ...step, status: 'dismissed' }, { ...step, branchId: 9 }];
  assert.equal(nextRequiredStep(irrelevant, owner), undefined);
  assert.equal(nextRequiredStep([...irrelevant, step], owner), step);
});

test('После отмены следующий шаг зависит от сверенного ответа шлюза', () => {
  const linked = { ...step, status: 'booked', appointmentId: 8 };
  assert.equal(nextRequiredStep([linked], owner), undefined);
  assert.equal(nextRequiredStep([step], owner), step);
  assert.equal(stepNeedsReview(step, owner, '2026-12-21'), true);
  assert.equal(stepNeedsReview(step, owner, '2026-12-20'), false);
  assert.equal(stepNeedsReview({ ...step, match: { ...step.match, warning: 'Предупреждение' } }, owner, '2026-12-20'), true);
});

test('Ближайший визит не включает отмену, завершённый визит или чужую карточку', () => {
  const visit = { ...owner, id: 1, day: '2026-12-15', timeFrom: '09:30', timeTo: '10:00', status: 'confirmed' };
  const upcoming = upcomingAppointments([
    { ...visit, id: 2, status: 'cancelled' }, { ...visit, id: 3, visitState: 'completed' },
    { ...visit, id: 4, patientId: 999 }, { ...visit, id: 5, timeFrom: '10:45', timeTo: '11:15' }, visit,
  ], owner, Date.parse('2026-12-15T04:40:00Z'));
  assert.deepEqual(upcoming.map(v => v.id), [1, 5]);
  assert.deepEqual(upcomingAppointments([visit], owner, Date.parse('2026-12-15T05:00:00Z')), []);
});

test('Настройки локали и локальный список безопасно переживают устаревшее значение', () => {
  assert.equal(languageFromStored('kk'), 'kk');
  for (const invalid of ['kz', null, 1]) assert.equal(languageFromStored(invalid), 'ru');
  assert.match(patientText('kk', 'ready'), /Қабылдауға/);
  assert.equal(patientDate('2026-12-15', 'kk-KZ', 2026), '15 желтоқсан');
  assert.equal(patientDate('2025-12-15', 'kk-KZ', 2026), '2025 жылғы 15 желтоқсан');
  assert.deepEqual(readIds('[1,1,2,3,"4"]', Number.isSafeInteger, 2), [1, 2]);
  assert.deepEqual(readIds('broken data', Number.isSafeInteger, 2), []);
});

