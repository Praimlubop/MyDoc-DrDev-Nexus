/**
 * Экономика шагов после приёма — модуль для будущего кабинета руководителя клиники.
 *
 * HTTP-маршрута нет намеренно: финансовые данные не отдаются врачу ни на экране, ни через API
 * (решение пользователя 13.12). Подключать — только к роли руководителя с отдельной проверкой прав в core/access.ts.
 *
 * Четыре разных величины, которые нельзя смешивать:
 * 1. Стоимость созданных записей — цена услуги в записи MyDoc (что клиника может получить).
 * 2. Фактические оплаты — платежи из /journalpayments по этим записям, с возвратами и частичными оплатами.
 * 3. Потенциал незавершённых маршрутов — оценка по прайсу для шагов без записи.
 * 4. Доказанный дополнительный эффект — по этим данным не вычисляется: запись после шага связана с ним по времени,
 *    а не причинно. Нужен пилот с контрольной группой (см. docs/PILOT.md).
 */
import type { RawJournal } from '../mydoc/mappers.ts';

export interface EconomicStep {
  id: string;
  patientId: number;
  /** Услуга шага; шаг без услуги в деньгах не участвует. */
  serviceId: number | null;
  /** Когда врач отправил шаг пациенту (ISO). Записи, созданные раньше, — не заслуга шага. */
  decidedAt: string | null;
  /** Цена по прайсу — для потенциала и как запасная цена записи. */
  listPrice: number;
}

export interface PaymentRow {
  client_id: number;
  record_id: number | null;
  /** Возврат приходит отрицательной суммой. */
  money: number;
}

export type LineState = 'done' | 'booked' | 'no_show' | 'cancelled';

export interface EconomicLine {
  recordId: number;
  serviceId: number;
  patientId: number;
  state: LineState;
  cost: number;
  paid: number;
  stepIds: string[];
}

export interface EconomicReport {
  lines: EconomicLine[];
  /** 1. Стоимость активных и состоявшихся записей после шага. */
  bookedValue: number;
  /** Отменённые и неявки — отдельно, в стоимость не входят. */
  cancelledValue: number;
  noShowValue: number;
  /** 2. Фактически оплачено (нетто, после возвратов). */
  paid: number;
  /** 3. Потенциал: шаги с услугой, по которым записи нет. Оценка. */
  pendingPotential: number;
  /** 4. Не вычисляется без контрольной группы. */
  provenEffect: null;
  provenEffectNote: string;
}

const stateOf = (row: RawJournal, nowMs: number): LineState => {
  if (row.rec_status === 0) return 'cancelled';
  if (row.status === 2) return 'done';
  if (row.status === 3) return 'no_show';
  // Время прошло, а отметки «пришёл» нет — неявка для денег (не считаем как ожидаемую выручку).
  const endMs = (row.day + row.timeto) * 1000;
  return endMs <= nowMs ? 'no_show' : 'booked';
};

/**
 * @param journalByPatient журнал MyDoc по пациентам (уже перепроверенный по patient_id)
 * @param payments платежи из /journalpayments по этим пациентам
 */
export function careEconomics(steps: EconomicStep[], journalByPatient: Map<number, RawJournal[]>, payments: PaymentRow[], nowMs: number): EconomicReport {
  const lines = new Map<string, EconomicLine>();
  const covered = new Set<string>();
  for (const st of steps) {
    if (st.serviceId === null || !st.decidedAt) continue;
    const sentMs = Date.parse(st.decidedAt);
    for (const row of journalByPatient.get(st.patientId) ?? []) {
      if (row.patient_id !== st.patientId || row.dateadd * 1000 < sentMs) continue;
      const detail = row.details?.find((d) => d.service_id === st.serviceId);
      if (!detail) continue;
      // Одна услуга в одной записи — одна строка, сколько бы шагов на неё ни ссылалось.
      const key = `${row.id}:${st.serviceId}`;
      const prev = lines.get(key);
      if (prev) {
        if (!prev.stepIds.includes(st.id)) prev.stepIds.push(st.id);
        continue;
      }
      lines.set(key, { recordId: row.id, serviceId: st.serviceId, patientId: st.patientId, state: stateOf(row, nowMs), cost: detail.cost || st.listPrice, paid: 0, stepIds: [st.id] });
    }
  }

  // Оплата записи делится между её услугами пропорционально цене; строка не может быть оплачена больше своей цены и меньше нуля.
  const net = new Map<string, number>();
  for (const p of payments) {
    if (!p.record_id) continue;
    const k = `${p.client_id}:${p.record_id}`;
    net.set(k, (net.get(k) ?? 0) + Number(p.money || 0));
  }
  const recordCost = new Map<number, number>();
  for (const [pid, rows] of journalByPatient)
    for (const row of rows) if (row.patient_id === pid) recordCost.set(row.id, (row.details ?? []).reduce((sum, d) => sum + (d.cost || 0), 0));
  for (const l of lines.values()) {
    const total = net.get(`${l.patientId}:${l.recordId}`) ?? 0;
    const whole = recordCost.get(l.recordId) || l.cost;
    l.paid = whole > 0 ? Math.max(0, Math.min(l.cost, (total * l.cost) / whole)) : 0;
  }

  const all = [...lines.values()];
  // Шаг закрыт деньгами, только если запись активна или визит состоялся; после отмены или неявки он снова в потенциале.
  for (const l of all) if (l.state === 'booked' || l.state === 'done') for (const id of l.stepIds) covered.add(id);
  const sum = (xs: EconomicLine[], f: (l: EconomicLine) => number) => Math.round(xs.reduce((a, l) => a + f(l), 0));
  return {
    lines: all,
    bookedValue: sum(all.filter((l) => l.state === 'booked' || l.state === 'done'), (l) => l.cost),
    cancelledValue: sum(all.filter((l) => l.state === 'cancelled'), (l) => l.cost),
    noShowValue: sum(all.filter((l) => l.state === 'no_show'), (l) => l.cost),
    paid: sum(all, (l) => l.paid),
    pendingPotential: Math.round(steps.filter((s) => s.serviceId !== null && !covered.has(s.id)).reduce((a, s) => a + s.listPrice, 0)),
    provenEffect: null,
    provenEffectNote: 'Запись после шага связана с ним по времени, а не причинно. Дополнительный эффект измеряется только в пилоте с контрольной группой.',
  };
}
