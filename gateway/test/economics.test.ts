import { describe, expect, it } from 'vitest';
import { careEconomics, type EconomicStep } from '../src/analytics/economics.ts';
import type { RawJournal } from '../src/mydoc/mappers.ts';

const DAY = (iso: string) => Date.parse(iso + 'T00:00:00+05:00') / 1000;
const NOW = (DAY('2030-01-20') + 12 * 3600) * 1000;
const SENT = '2030-01-10T10:00:00.000Z';
const row = (id: number, pid: number, day: string, services: Array<[number, number]>, o: Partial<RawJournal> = {}): RawJournal => ({
  id, patient_id: pid, dateadd: DAY('2030-01-11'), day: DAY(day), timefrom: 36000, timeto: 37800, comment: null, master_id: 1, status: 1, rec_status: 1, branch_id: 2, last_update_time: '',
  details: services.map(([service_id, cost], i) => ({ detail_id: id * 10 + i, service_id, cost, serv_cost: cost, duration: 1800, detail_status: 1 })),
  ...o,
});
const step = (id: string, pid: number, serviceId: number | null, listPrice = 1000): EconomicStep => ({ id, patientId: pid, serviceId, decidedAt: SENT, listPrice });

describe('экономика шагов (модуль руководителя)', () => {
  it('разделяет записи, оплаты, потенциал; эффект не вычисляет', () => {
    const journal = new Map([
      [1, [row(10, 1, '2030-01-25', [[100, 3000]]), row(11, 1, '2030-01-15', [[200, 2000]], { status: 2 })]],
      [2, [row(20, 2, '2030-01-25', [[100, 3000]], { rec_status: 0 }), row(21, 2, '2030-01-15', [[300, 5000]])]],
    ]);
    const r = careEconomics(
      [step('a', 1, 100), step('b', 1, 200), step('c', 2, 100), step('d', 2, 300), step('e', 2, 400, 7000), step('f', 1, null)],
      journal,
      [{ client_id: 1, record_id: 11, money: 2000 }, { client_id: 1, record_id: 10, money: 1000 }, { client_id: 2, record_id: 21, money: 5000 }, { client_id: 2, record_id: 21, money: -5000 }],
      NOW,
    );
    expect(r.bookedValue).toBe(5000); // 10 активна (3000) + 11 состоялась (2000)
    expect(r.cancelledValue).toBe(3000); // 20 отменена
    expect(r.noShowValue).toBe(5000); // 21 прошла без «пришёл»
    expect(r.paid).toBe(3000); // 2000 + частичная 1000; 5000 возвращены
    expect(r.pendingPotential).toBe(9000); // c (отменена, 1000), d (неявка, 1000), e (нет записи, 7000)
    expect(r.provenEffect).toBeNull();
  });

  it('одна услуга в одной записи считается один раз; запись до шага не считается; чужой платёж не засчитывается', () => {
    const journal = new Map([[1, [row(10, 1, '2030-01-25', [[100, 3000], [101, 1000]]), row(12, 1, '2030-01-25', [[500, 9000]], { dateadd: DAY('2030-01-05') })]]]);
    const r = careEconomics([step('a', 1, 100), step('dup', 1, 100), step('old', 1, 500)], journal, [{ client_id: 1, record_id: 10, money: 4000 }, { client_id: 9, record_id: 10, money: 99999 }], NOW);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0].stepIds).toEqual(['a', 'dup']);
    expect(r.bookedValue).toBe(3000);
    expect(r.paid).toBe(3000); // 4000 за запись на 4000 → 3000 приходится на услугу шага
  });
});
