import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownDocument, ownPayment, safeFile, estimate, validCheckout } from './financeRules.ts';

const owner = { tenantId: 'a', branchId: 5, patientId: 20 };
const visit = { ...owner, id: 77, totalPrice: 3000 };
const p = { ...owner, appointmentId: 77, amount: 1200, kind: 'income', source: 'live' };
const doc = { id: 'consent:a:5', kind: 'consent', branchId: 5 };
const gateway = 'https://gateway.example';
const file = gateway + '/v1/files/document?t=body.signature';
const receipt = 'https://consumer.oofd.kz/?i=5';

test('Один номер филиала у двух клиник', () => {
  assert.ok(ownPayment(p, owner));
  assert.ok(ownDocument(doc, owner));
  assert.ok(ownDocument({ ...doc, id: 'receipt:a:86', kind: 'receipt' }, owner));
  for (const other of [{...owner, tenantId: 'b'}, {...owner, branchId: 6}]) {
    assert.equal(ownPayment(p, other), false);
    assert.equal(ownDocument(doc, other), false);
  }
  assert.equal(ownPayment({ ...p, tenantId: undefined }, owner), false);
  assert.equal(ownDocument({ ...doc, id: 'consent:a:6' }, owner), false);
});

test('Защищённые образцы и чеки не взаимозаменяемы', () => {
  assert.equal(safeFile(file, false, gateway), file);
  assert.equal(safeFile(receipt, true, gateway), receipt);
  assert.equal(safeFile(file, true, gateway), null);
  assert.equal(safeFile(receipt, false, gateway), null);
  for (const link of [null, undefined, '', 'file:///data', 'javascript:alert(0)', file + '&other=1',
    'https://consumer.oofd.kz.evil.example/', 'https://x@consumer.oofd.kz/', file.replace('https:', 'http:'),
    file.replace('gateway.', 'foreign.')]) {
    assert.equal(safeFile(link, true, gateway), null);
    assert.equal(safeFile(link, false, gateway), null);
  }
});

test('Частичная оплата, возврат и чужие операции', () => {
  assert.equal(estimate(visit, [p, { ...p, kind: 'refund', amount: 300 }, { ...p, kind: 'expense' },
    { ...p, tenantId: 'b' }, { ...p, appointmentId: 78 }]).due, 2100);
  assert.equal(estimate(visit, [{ ...p, kind: 'refund' }]).due, 3000);
  assert.equal(estimate(visit, [p,p,p]).due, 0);
});

test('Имитация не уменьшает реальный остаток', () => {
  assert.deepEqual(estimate(visit, [p, { ...p, source: 'mock' }]), { due: 1800, simulated: true });
});

test('Только подтверждённая имитация нужного визита', () => {
  const result = { source: 'mock', status: 'paid', paidAt: '2026-04-01T12:00:00Z', amount: 345, appointmentId: 77, note: 'demo', provider: 'kaspi' };
  assert.ok(validCheckout(result, 77));
  assert.ok(validCheckout({ ...result, status: 'already_paid', paidAt: null }, 77));
  for (const delta of [{ source: 'live' }, { appointmentId: 22 }, { amount: -1 }, { paidAt: null }, { status: 'unknown' }]) {
    assert.equal(validCheckout({ ...result, ...delta }, 77), false);
  }
});

test('Документы и платежи с пометкой карточки: только своей карточки', () => {
  const owner = { tenantId: 'a', branchId: 6, patientId: 1 };
  const doc = { id: 'consent:a:6:1', kind: 'consent', branchId: 6, tenantId: 'a', patientId: 1, title: '', date: '2026-12-13', url: null, mimeType: 'text/html', source: 'local' };
  assert.ok(ownDocument(doc, owner));
  assert.equal(ownDocument({ ...doc, id: 'consent:a:6:2', patientId: 2 }, owner), false);
  assert.equal(ownDocument({ ...doc, tenantId: 'b' }, owner), false);
  const pay = { id: 5, tenantId: 'a', patientId: 1, branchId: 6, appointmentId: 9, amount: 100, date: '2026-12-13', kind: 'income', hasReceipt: false, source: 'live' };
  assert.ok(ownPayment(pay, owner));
  assert.equal(ownPayment({ ...pay, patientId: 2 }, owner), false);
});
