// node --experimental-strip-types --test src/features/patient/rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { belongs, canMove, ofCard, conditional, withinStep, patientSteps, matchedService } from './rules.ts';

const owner = { patientId: 42, tenantId: 'test', branchId: 2 };
const service = { id: 7, name: 'Тест', branchId: 2, online: true };
const step = { ...owner, id: 's', status: 'confirmed', quote: 'Тестовый шаг',
  dueFrom: '2030-02-01', dueTo: '2030-02-03',
  match: { branchId: 2, serviceName: service.name, serviceId: 7 } };
const now = Date.parse('2030-02-01T05:00:00Z');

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
test('Срок врача включает обе границы, неверные даты блокируют переход', () => {
  for (const d of ['2030-02-01','2030-02-03']) assert.ok(withinStep(d,step));
  for (const d of ['2030-01-31','2030-02-04','invalid']) assert.equal(withinStep(d,step),false);
  for (const dueTo of ['2030-02-30','2030-01-01']) assert.equal(matchedService({...step,dueTo},owner,[service]),null);
});
test('Скрыты черновики и чужие шаги, ближайший срок первым, завершённое в конце',()=>{
  const list=[{...step,status:'done'}, {...step,status:'suggested'}, {...step,branchId:19},
    {...step,status:'dismissed'}, {...step,dueTo:null}, step, {...step,status:'overdue'}];
  const result=patientSteps(list,owner);
  assert.deepEqual(result.map(s=>s.status), ['overdue','confirmed','confirmed','done']);
  assert.equal(result[1],step);
  assert.equal(list[0].status,'done');
});
test('Запрет переноса с начала визита по Алматы и после отмены', () => {
  const visit = {day:'2030-02-01',timeFrom:'10:00',status:'waiting'};
  assert.ok(canMove(visit,now-1));
  assert.equal(canMove(visit,now),false);
  assert.equal(canMove({...visit,status:'cancelled'},now-1),false);
});
test('Условный шаг не обязательный: после обязательных и записанных, пока не записан и не снят врачом', () => {
  const cond = { ...step, id: 'c', condition: 'Если ТТГ выше нормы', dueFrom: null, dueTo: '2030-03-01' };
  assert.equal(conditional(cond), true);
  for (const patch of [{ condition: '  ' }, { condition: undefined }, { appointmentId: 5 }, { status: 'done' }, { status: 'booked' }])
    assert.equal(conditional({ ...cond, ...patch }), false);
  const result = patientSteps([cond, { ...step, id: 'b', status: 'booked' }, step], owner);
  assert.deepEqual(result.map(s => s.id), ['s', 'b', 'c']);
  // Запись по условному шагу по-прежнему доступна: условие решает пациент вместе с врачом.
  assert.equal(matchedService(cond, owner, [service]), service);
});

test('Документы и платежи: только выбранной карточки; без пометок — по филиалу', () => {
  const owner = { tenantId: 'md', branchId: 2, patientId: 1001 };
  assert.equal(ofCard({ tenantId: 'md', branchId: 2, patientId: 1001 }, owner), true);
  assert.equal(ofCard({ tenantId: 'md', branchId: 2, patientId: 1002 }, owner), false);
  assert.equal(ofCard({ tenantId: 'other', branchId: 2, patientId: 1001 }, owner), false);
  assert.equal(ofCard({ branchId: 2 }, owner), true);
  assert.equal(ofCard({ branchId: 3 }, owner), false);
});
