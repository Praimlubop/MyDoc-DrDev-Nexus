import type { Appointment, CheckoutResponse, PatientDocument, Payment } from '../../../../contracts/api';
import type { RecordKey } from './rules';

// Шлюз 832ea4e и новее помечает документ клиникой и карточкой (`tenantId`, `patientId`): на одном телефоне
// бывает несколько карточек. Старый шлюз c0b693a кодировал подписчика только в id — для него разбор id ниже.
export function ownDocument(d: PatientDocument, owner: RecordKey) {
  if (d.tenantId !== undefined || d.patientId !== undefined) {
    return d.branchId === owner.branchId && d.tenantId === owner.tenantId && d.patientId === owner.patientId;
  }
  const [kind, tenant, suffix, ...extra] = d.id.split(':');
  return d.branchId === owner.branchId && kind === d.kind && tenant === owner.tenantId &&
    !!suffix && !extra.length && (kind === 'receipt' || suffix === String(owner.branchId));
}

export function ownPayment(p: Payment, owner: RecordKey) {
  return p.branchId === owner.branchId && p.tenantId === owner.tenantId && (p.patientId === undefined || p.patientId === owner.patientId);
}

// Только подтверждённый домен ОФД и подписанные образцы текущего шлюза.
export function safeFile(raw: string | null | undefined, receipt: boolean, gateway: string) {
  if (!raw || !/^https:\/\//.test(raw) || /[\s\\#]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (receipt) return url.origin === 'https://consumer.oofd.kz' ? url.href : null;
    return url.origin === new URL(gateway).origin && url.pathname === '/v1/files/document' &&
      /^\?t=[a-zA-Z0-9._~-]+$/.test(url.search) ? url.href : null;
  } catch { return null; }
}

export function estimate(visit: Appointment, payments: Payment[]) {
  const related = payments.filter(p => ownPayment(p, visit) && p.appointmentId === visit.id);
  const paid = related.reduce((sum, p) => p.source !== 'live' || p.kind === 'expense' ? sum :
    sum + (p.kind === 'refund' ? -1 : 1) * Math.abs(p.amount), 0);
  return {
    due: Math.max(0, visit.totalPrice - Math.max(0, paid)),
    simulated: related.some(p => p.source === 'mock' && p.kind === 'income'),
  };
}

export function validCheckout(result: CheckoutResponse, id: number) {
  return !!result && result.appointmentId === id && result.source === 'mock' && result.provider === 'kaspi' &&
    typeof result.note === 'string' && Number.isFinite(result.amount) && result.amount >= 0 &&
    (result.status === 'already_paid' || (result.status === 'paid' && result.amount > 0 &&
      !!result.paidAt && Number.isFinite(Date.parse(result.paidAt))));
}
