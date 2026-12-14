import type { Appointment, CareStep } from '../../../../contracts/api';
import { belongs, patientSteps, validRange, type RecordKey } from './rules.ts';

export function bookedStep(step: CareStep) {
  return step.status === 'booked' || (step.status === 'confirmed' && step.appointmentId != null);
}

export function optionalStep(step: CareStep) {
  return Boolean(step.condition?.trim()) && step.status !== 'done' && !bookedStep(step);
}

export function stepNeedsReview(step: CareStep, owner: RecordKey, today: string) {
  return step.status === 'overdue' || !step.match || step.match.branchId !== owner.branchId ||
    !!step.match.warning || !step.quote?.trim() || !validRange(step) || (!!step.dueTo && step.dueTo < today);
}

export function nextRequiredStep(steps: CareStep[], owner: RecordKey) {
  return patientSteps(steps, owner).find(step =>
    !optionalStep(step) && !bookedStep(step) && step.status !== 'done',
  );
}

export function upcomingAppointments(visits: Appointment[], owner: RecordKey, now: number) {
  return visits.filter(visit => belongs(visit, owner) && !['cancelled', 'no_show'].includes(visit.status) &&
    visit.visitState !== 'completed' && Date.parse(visit.day + 'T' + visit.timeTo + ':00+05:00') > now)
    .sort((a, b) => (a.day + a.timeFrom).localeCompare(b.day + b.timeFrom));
}

export const readyItems = ['checkAddress', 'checkDocuments', 'checkQuestions'] as const;
export type ReadyItem = typeof readyItems[number];

export function readIds<T extends number | ReadyItem>(raw: string | null, valid: (x: unknown) => x is T, limit: number): T[] {
  try {
    const decoded: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(decoded) ? [...new Set(decoded.filter(valid))].slice(0, limit) : [];
  } catch {
    return [];
  }
}

