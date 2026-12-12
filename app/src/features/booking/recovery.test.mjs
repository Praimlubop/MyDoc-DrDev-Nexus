import assert from 'node:assert/strict';
import test from 'node:test';
import { findExisting, sameSlot, waitForResponse } from './recovery.ts';

const slot = { branchId: 2, doctorId: 33, day: '2030-01-01', timeFrom: '09:00', serviceIds: [10, 11] };
const visit = { ...slot, id: 1, status: 'waiting', services: [{id:11},{id:10}] };

test('Подтверждение требует полного совпадения услуг и времени', () => {
  assert.ok(sameSlot(visit,slot));
  for (const change of [{branchId:19},{doctorId:4},{day:'2031-01-01'},{timeFrom:'09:30'},
    {status:'cancelled'},{services:[{id:10}]},{services:[{id:10},{id:12}]}])
    assert.equal(sameSlot({...visit,...change},slot),false);
});
test('Отсутствие или неоднозначность не дают ложного успеха', () => {
  assert.equal(findExisting([],slot),undefined);
  assert.equal(findExisting([visit,{...visit,id:2}],slot),undefined);
  assert.equal(findExisting([visit],slot),visit);
});
test('Поздний ответ не запускает повторную отправку',async () => {
  let calls=0;
  const sent = new Promise(resolve => {calls++; setTimeout(()=>resolve(visit),30)});
  await assert.rejects(waitForResponse(sent,2),/timeout/);
  assert.equal(await sent,visit);
  assert.equal(calls,1);
});
test('Ошибка шлюза сохраняется, успешный ответ возвращается',async () => {
  await assert.rejects(waitForResponse(Promise.reject(new Error('SLOT_TAKEN'))),/SLOT_TAKEN/);
  assert.equal(await waitForResponse(Promise.resolve(visit)), visit);
});
