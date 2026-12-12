// node --experimental-strip-types --test src/features/patient/rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { belongs, canMove, eligible, matchedService } from './rules.ts';

const owner = { patientId: 42, tenantId: 'test', branchId: 2 };
const service = { id: 7, name: 'Тест', branchId: 2, online: true };
const step = { ...owner, id: 's', status: 'confirmed', quote: 'Тестовый шаг',
  dueFrom: '2030-02-01', dueTo: '2030-02-03',
  match: { branchId: 2, serviceName: service.name, serviceId: 7 } };
const now = Date.parse('2030-02-01T05:00:00Z');
const offer = { stepId: 's', branchId: 2, serviceName: service.name, serviceId: 7, status: 'open',
  day: '2030-02-02', timeFrom: '10:00', expiresAt: '2030-02-01T05:01:00Z' };

test('Карточка из другого филиала, клиники или профиля скрыта', () => {
  assert.equal(belongs(owner,owner), true);
  for (const patch of [{branchId:19}, {tenantId:'other'}, {patientId:43}])
    assert.equal(belongs({...owner,...patch},owner),false);
});
test('Предложение модели до подтверждения врача не участвует в записи', () => {
  for (const patch of [{status:'suggested',quote:'УЗИ не назначено'}, {status:'dismissed'}, {status:'done'}, {appointmentId:1}, {match:null}, {quote:''}])
    assert.equal(matchedService({...step,...patch},owner,[service]),null);
});
test('Услуга должна быть однозначной и доступной в выбранном филиале', () => {
  assert.equal(matchedService(step,owner,[service]),service);
  for (const catalog of [[],[service,service],[{...service,branchId:19}],[{...service,name:'Другая'}],[{...service,online:false}]])
    assert.equal(matchedService(step,owner,catalog),null);
});
test('Срок врача включает обе границы. Просроченные и чужие окна скрыты', () => {
  for (const day of ['2030-02-01','2030-02-03']) assert.ok(eligible({...offer,day,timeFrom:'10:01'},step,service,now));
  for (const patch of [{day:'2030-01-31'}, {day:'2030-02-04'}, {branchId:19}, {stepId:'x'}, {serviceId:4}, {status:'taken'}, {expiresAt:new Date(now).toISOString()}])
    assert.equal(eligible({...offer,...patch},step,service,now),false);
});
test('Запрет переноса с начала визита по Алматы и после отмены', () => {
  const visit = {day:'2030-02-01',timeFrom:'10:00',status:'waiting'};
  assert.ok(canMove(visit,now-1));
  assert.equal(canMove(visit,now),false);
  assert.equal(canMove({...visit,status:'cancelled'},now-1),false);
});
