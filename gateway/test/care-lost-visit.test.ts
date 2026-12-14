import { describe, expect, it } from 'vitest';
import { liveStatus, lostVisit, resolveSteps } from '../src/routes/care.ts';

/** Сутки в секундах; дни журнала MyDoc — полночь по Алматы (UTC+5). */
const DAY = 86400;
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 1000 - 5 * 3600;

const step = {
  id: 's1', tenantId: 'md', branchId: 2, patientId: 7, protocolId: 'p1', kind: 'lab', quote: 'ОАК', title: 'ОАК',
  dueFrom: '2026-12-14', dueTo: '2026-12-20', status: 'confirmed', updatedAt: '2026-12-13T10:00:00Z',
  match: { serviceId: 100, serviceName: 'ОАК', branchId: 2, confidence: 1, method: 'rules' },
  doctorId: 1, protocolDate: '2026-12-13', protocolAt: '2026-12-13T10:00:00Z', sourceAppointmentId: 1,
} as any;

const row = (id: number, iso: string, extra: Record<string, number> = {}) => ({
  id, patient_id: 7, branch_id: 2, day: day(iso), timefrom: 10 * 3600, timeto: 10 * 3600 + 900, status: 1, rec_status: 1,
  dateadd: 0, comment: null, master_id: 5, last_update_time: '', details: [{ detail_id: 1, service_id: 100, cost: 0, serv_cost: 0, duration: 15, detail_status: 1 }],
  ...extra,
});

const now = Date.parse('2026-12-16T12:00:00Z');

describe('Nexus Radar — шаг снова открыт после отмены', () => {
  it('отменённая запись не закрывает шаг, и радар знает, что запись была', () => {
    const journal = [row(10, '2026-12-17', { rec_status: 0 })];
    expect(liveStatus(step, journal as any, now).status).toBe('confirmed');
    expect(lostVisit(step, journal as any, now)).toEqual({ day: '2026-12-17', kind: 'cancelled', rowId: 10 });
  });

  it('неявка после времени приёма — тоже открытый шаг', () => {
    const journal = [row(11, '2026-12-15', { status: 3 })];
    expect(lostVisit(step, journal as any, now)).toEqual({ day: '2026-12-15', kind: 'no_show', rowId: 11 });
  });

  it('пациент перезаписался — шаг закрыт записью, отмена больше не важна', () => {
    const journal = [row(10, '2026-12-17', { rec_status: 0 }), row(12, '2026-12-18')];
    expect(liveStatus(step, journal as any, now).status).toBe('booked');
  });

  it('чужая услуга, исходный приём и записи до протокола не считаются', () => {
    const other = { ...row(13, '2026-12-17', { rec_status: 0 }), details: [{ detail_id: 1, service_id: 999, cost: 0, serv_cost: 0, duration: 15, detail_status: 1 }] };
    const source = row(1, '2026-12-17', { rec_status: 0 });
    const before = row(14, '2026-12-12', { rec_status: 0 });
    expect(lostVisit(step, [other, source, before] as any, now)).toBeNull();
    expect(DAY).toBe(86400);
  });
});

describe('Nexus Radar — защита от ложных срабатываний', () => {
  it('неявка в будущем невозможна: запись со статусом 3 до её времени не считается', () => {
    expect(lostVisit(step, [row(20, '2026-12-18', { status: 3 })] as any, now)).toBeNull();
  });

  it('выполненный шаг не открывается заново, даже если рядом есть отменённая запись', () => {
    const journal = [row(21, '2026-12-14', { rec_status: 0 }), row(22, '2026-12-15', { status: 2 })];
    expect(liveStatus(step, journal as any, now).status).toBe('done');
    expect(lostVisit(step, journal as any, now)).toBeNull();
  });

  it('отклонённый врачом или предложенный шаг не открывается', () => {
    const journal = [row(23, '2026-12-17', { rec_status: 0 })];
    expect(lostVisit({ ...step, status: 'dismissed' }, journal as any, now)).toBeNull();
    expect(lostVisit({ ...step, status: 'suggested' }, journal as any, now)).toBeNull();
  });

  it('изоляция: отмена другого пациента и в другом филиале не открывает шаг', () => {
    const otherPatient = { ...row(24, '2026-12-17', { rec_status: 0 }), patient_id: 8 };
    const otherBranch = { ...row(25, '2026-12-17', { rec_status: 0 }), branch_id: 19 };
    expect(lostVisit(step, [otherPatient, otherBranch] as any, now)).toBeNull();
  });

  it('дата — день отменённого приёма; берём последнюю отмену', () => {
    const journal = [row(26, '2026-12-15', { rec_status: 0 }), row(27, '2026-12-19', { rec_status: 0 })];
    expect(lostVisit(step, journal as any, now)).toEqual({ day: '2026-12-19', kind: 'cancelled', rowId: 27 });
  });
});

describe('одна запись закрывает один шаг', () => {
  const later = { ...step, id: 's2', title: 'ОАК через 3 месяца', dueFrom: '2027-03-10', dueTo: '2027-03-20' };
  const colleague = { ...step, id: 's3', doctorId: 2, protocolAt: '2026-12-14T09:00:00Z', protocolDate: '2026-12-14' };

  it('два назначения одной услуги: одна запись закрывает только ближайшее', () => {
    const r = resolveSteps([later, step], [row(30, '2026-12-17')] as any, now);
    expect(r.get('s1')!.live).toEqual({ status: 'booked', appointmentId: 30 });
    expect(r.get('s2')!.live).toEqual({ status: 'confirmed', appointmentId: null });
  });

  it('вторая запись закрывает второе назначение', () => {
    const r = resolveSteps([step, later], [row(30, '2026-12-17'), row(31, '2027-03-12')] as any, now);
    expect(r.get('s1')!.live.appointmentId).toBe(30);
    expect(r.get('s2')!.live.appointmentId).toBe(31);
  });

  it('шаги двух врачей с одной услугой: запись достаётся раньше подписанному протоколу', () => {
    const r = resolveSteps([colleague, step], [row(40, '2026-12-17')] as any, now);
    expect(r.get('s1')!.live.appointmentId).toBe(40);
    expect(r.get('s3')!.live.status).toBe('confirmed');
  });

  it('пришёл и записан снова: выполненный приём и будущая запись — разным шагам', () => {
    const past = { ...row(50, '2026-12-15'), status: 2 };
    const r = resolveSteps([step, later], [past, row(51, '2027-03-12')] as any, now);
    expect(r.get('s1')!.live).toEqual({ status: 'done', appointmentId: 50 });
    expect(r.get('s2')!.live).toEqual({ status: 'booked', appointmentId: 51 });
  });

  it('запись, закреплённая за выполненным вручную шагом, другому не засчитывается', () => {
    const manual = { ...step, id: 's0', status: 'done', appointmentId: 60 };
    const r = resolveSteps([manual, later], [row(60, '2026-12-17')] as any, now);
    expect(r.get('s2')!.live.status).toBe('confirmed');
  });

  it('одна отмена открывает заново только один шаг', () => {
    const r = resolveSteps([step, colleague], [row(70, '2026-12-17', { rec_status: 0 })] as any, now);
    expect(r.get('s1')!.lost).toEqual({ day: '2026-12-17', kind: 'cancelled', rowId: 70 });
    expect(r.get('s3')!.lost).toBeNull();
  });
});
