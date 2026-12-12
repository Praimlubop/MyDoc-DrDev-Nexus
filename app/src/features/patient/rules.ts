import type { Appointment, CareStep, PatientProfile, Service, SlotOffer } from '../../../../contracts/api';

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
  if (!belongs(step, owner) || step.status !== 'confirmed' || step.appointmentId ||
      !step.quote.trim() || !match || match.branchId !== owner.branchId) return null;
  const services = catalog.filter(s => s.online && s.branchId === owner.branchId &&
    s.id === match.serviceId && s.name === match.serviceName);
  return services.length === 1 ? services[0] : null;
}

export function eligible(offer: SlotOffer, step: CareStep, service: Service, now: number) {
  return offer.status === 'open' && Date.parse(offer.expiresAt) > now &&
    Date.parse(offer.day + 'T' + offer.timeFrom + ':00+05:00') > now &&
    offer.stepId === step.id && offer.branchId === step.branchId && offer.serviceId === service.id &&
    offer.serviceName === service.name && (!step.dueFrom || offer.day >= step.dueFrom) &&
    (!step.dueTo || offer.day <= step.dueTo);
}
