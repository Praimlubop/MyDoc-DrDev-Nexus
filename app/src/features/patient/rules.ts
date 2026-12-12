import type { Appointment, CareStep, PatientProfile, Service } from '../../../../contracts/api';

export type RecordKey = PatientProfile['records'][number];
export function belongs(row: RecordKey, owner: RecordKey) {
  return row.branchId === owner.branchId && row.tenantId === owner.tenantId && row.patientId === owner.patientId;
}

export function canMove(visit: Appointment, now: number) {
  return ['waiting','confirmed','prepaid'].includes(visit.status) &&
    (!visit.visitState || visit.visitState === 'not_started') &&
    Date.parse(visit.day + 'T' + visit.timeFrom + ':00+05:00') > now;
}

export function matchedService(step: CareStep, owner: RecordKey, catalog: Service[]) {
  const match = step.match;
  if (!belongs(step, owner) || step.status !== 'confirmed' || step.appointmentId != null || !step.id || !validRange(step) ||
      !step.quote.trim() || !match || match.branchId !== owner.branchId) return null;
  const services = catalog.filter(s => s.online && s.branchId === owner.branchId &&
    s.id === match.serviceId && s.name === match.serviceName);
  return services.length === 1 ? services[0] : null;
}

function validDate(value: string) {
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function validRange(step: CareStep) {
  return (step.dueFrom == null || validDate(step.dueFrom)) &&
    (step.dueTo == null || validDate(step.dueTo)) &&
    (!step.dueFrom || !step.dueTo || step.dueFrom <= step.dueTo);
}

export function withinStep(day: string, step: CareStep) {
  return validRange(step) && validDate(day) && (!step.dueFrom || day >= step.dueFrom) &&
    (!step.dueTo || day <= step.dueTo);
}

export function patientSteps(steps: CareStep[], owner: RecordKey) {
  const priority = { overdue: 0, confirmed: 1, booked: 2, done: 3, suggested: 4, dismissed: 5 };
  return steps.filter(s => belongs(s, owner) && ['confirmed','overdue','booked','done'].includes(s.status))
    .sort((a,b) => priority[a.status] - priority[b.status] ||
      (a.dueTo || '9999-12-31').localeCompare(b.dueTo || '9999-12-31'));
}
