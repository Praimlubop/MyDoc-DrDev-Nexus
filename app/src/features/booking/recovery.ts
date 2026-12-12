import type { Appointment, CreateAppointmentRequest } from '../../../../contracts/api';

export type Slot = Omit<CreateAppointmentRequest, 'idempotencyKey'>;

export function sameSlot(visit: Appointment, slot: Slot) {
  return visit.branchId === slot.branchId && visit.doctorId === slot.doctorId &&
    visit.day === slot.day && visit.timeFrom === slot.timeFrom && visit.status !== 'cancelled' &&
    visit.services.length === slot.serviceIds.length &&
    slot.serviceIds.every(id => visit.services.some(s => s.id === id));
}

// A read can establish that the slot is already booked, never that a delayed write failed.
export function findExisting(visits: Appointment[], slot: Slot) {
  const matches = visits.filter(v => sameSlot(v, slot));
  return matches.length === 1 ? matches[0] : undefined;
}

// This only stops waiting. It cannot cancel a write that reached the gateway.
export async function waitForResponse<T>(pending: Promise<T>, ms = 20000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
