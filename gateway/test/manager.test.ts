import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { aggregateSteps, periodWindow } from '../src/analytics/clinic-intelligence.ts';
import { hashPassword } from '../src/core/crypto.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';
import { CARE_STEPS, type StoredStep } from '../src/routes/care.ts';
import type { RawJournal } from '../src/mydoc/mappers.ts';

// Синтетические данные: телефоны, пароли и имена выдуманы.
const MANAGER_PHONE = '77000000090';
const DOCTOR_PHONE = '77000000002';
const PATIENT_PHONE = '77000000001';
const MANAGER_PASSWORD = 'Manager-pass-2026';
const NOW = Date.parse('2026-12-14T06:00:00Z'); // 14.12.2026 11:00 Алматы
const dayTs = (iso: string) => Date.parse(`${iso}T00:00:00+05:00`) / 1000;

const DATA: Record<string, unknown> = {
  branches: [{ id: 2, name: 'Филиал А', short_name: 'А', director: '', bin: '' }, { id: 19, name: 'Филиал Б', short_name: 'Б', director: '', bin: '0' }],
  users: [{ id: 437, fullname: 'Врач Тестовый', username: DOCTOR_PHONE }],
  userpositions: [{ id: 1, user_id: 437, pos_id: 5, branch_id: 2 }],
  positions: [{ id: 5, branch_id: 2, name: 'Врач УЗИ' }],
  bookingservices: {
    services: [
      { id: 20, branch_id: 2, cat_id: 1, name: 'Услуга Б', cost: '5000', duration: 1800, isonline: 1, first_date: null, slots_count: 1 },
      { id: 30, branch_id: 2, cat_id: 1, name: 'Услуга В', cost: '7000', duration: 1800, isonline: 1, first_date: null, slots_count: 1 },
    ],
  },
};
const PATIENTS = [{ id: 1001, branch_id: 2, fio: 'Пациентова Анна', dob: '01.02.1990', sex: 0, phone: PATIENT_PHONE, iin: '123456789012', online_access: 1, last_update_time: '' }];

const row = (id: number, o: Omit<Partial<RawJournal>, 'day'> & { service: number; day: string }): RawJournal => ({
  id, patient_id: 1001, dateadd: dayTs('2026-12-01'), day: dayTs(o.day), timefrom: 36000, timeto: 37800, comment: null, master_id: 437,
  status: 1, rec_status: 1, branch_id: 2, last_update_time: '',
  details: [{ detail_id: id, service_id: o.service, cost: 1, serv_cost: 1, duration: 1800, detail_status: 1 }],
  ...Object.fromEntries(Object.entries(o).filter(([k]) => !['service', 'day'].includes(k))),
});
const JOURNAL: RawJournal[] = [
  row(11, { service: 10, day: '2026-12-10', rec_status: 0 }), // отмена, потом записались заново
  row(12, { service: 10, day: '2026-12-20' }), // новая запись (предстоит)
  row(21, { service: 20, day: '2026-12-11', rec_status: 0 }), // отмена — одна на два шага одной услуги
  row(31, { service: 30, day: '2026-12-12', status: 3 }), // неявка
  row(41, { service: 40, day: '2026-12-13', status: 2 }), // пришёл
];

const step = (id: string, o: Partial<StoredStep> & { service: number | null }): StoredStep => ({
  id, tenantId: 'md', branchId: 2, patientId: 1001, protocolId: 'local:p1', kind: 'diagnostic', quote: 'q', title: 'Шаг',
  dueFrom: null, dueTo: '2026-12-30', match: o.service ? { serviceId: o.service, serviceName: 'Услуга', branchId: 2, confidence: 1, method: 'exact' } : null,
  status: 'confirmed', appointmentId: null, updatedAt: '2026-12-02T00:00:00Z', doctorId: 437, protocolDate: '2026-12-01', protocolAt: '2026-12-01T05:00:00Z',
  sourceAppointmentId: null, concept: 'c', suggested: { title: 'Шаг', serviceId: o.service, dueFrom: null, dueTo: null }, createdAt: '2026-12-12T05:00:00Z',
  ...Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'service')),
});
const STEPS: StoredStep[] = [
  step('A', { service: 10, dueTo: '2026-12-13' }), // отмена → запись заново: восстановлен, запись есть
  step('B', { service: 20, dueTo: '2026-11-20' }), // просрочен больше 14 дней, отмена
  step('C', { service: 20, dueTo: '2026-12-20' }), // та же услуга, отмена одна — достаётся только B
  step('D', { service: 30, dueTo: '2026-12-30' }), // неявка
  step('E', { service: 40 }), // визит состоялся
  step('F', { service: 50, status: 'suggested' }),
  step('G', { service: 50, status: 'dismissed' }),
  step('H', { service: 50, condition: 'при болях' }),
  step('I', { service: null }),
];

let fetchCalls = 0;
function fakeFetch(): typeof fetch {
  return async (input) => {
    fetchCalls++;
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    const q = url.searchParams;
    let data: unknown = DATA[path] ?? [];
    if (path === 'patients') data = PATIENTS.filter((p) => p.phone === q.get('phone'));
    if (path === 'journal') data = JOURNAL.filter((r) => (!q.get('patient_id') || String(r.patient_id) === q.get('patient_id')) && (!q.get('day') || String(r.day) === q.get('day')));
    if (path === 'worktime') data = [{ id: 1, branch_id: 2, day: dayTs('2026-12-15'), doc_id: 437, status_day: 1, time_from: 32400, time_to: 43200 }, { id: 2, branch_id: 2, day: dayTs('2026-12-16'), doc_id: 437, status_day: 0, time_from: 32400, time_to: 43200 }];
    return new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data, Pagination: path === 'worktime' ? { TotalPages: 1 } : null }), { status: 200 });
  };
}

async function makeApp(env: Record<string, string> = {}, testStand = true) {
  const configs = TENANTS.map((t) => ({ ...t, testStand }));
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, configs, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fakeFetch() }));
  const store = new Store();
  for (const s of STEPS) store.set(CARE_STEPS, s.id, s);
  const managers = JSON.stringify([{ phone: MANAGER_PHONE, tenantId: 'md', hash: await hashPassword(MANAGER_PASSWORD) }, { phone: DOCTOR_PHONE, tenantId: 'md', hash: await hashPassword(MANAGER_PASSWORD) }]);
  const app = createApp({ SESSION_SECRET: 'x'.repeat(32), DEMO_MODE: testStand ? '1' : '0', DEMO_PASSWORD: 'demo-pass', DEMO_PHONES: `${PATIENT_PHONE},${DOCTOR_PHONE}`, MANAGER_ACCOUNTS: managers, MANAGER_REAL_DATA: '1', ...env }, { registry, store, now: () => NOW });
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await app.request(`/v1${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  const login = async (role: string, phone: string, password: string) => (await call('POST', '/auth/login', { role, phone, password }));
  return { call, login, store };
}


describe('Nexus Clinic Intelligence: роль manager', () => {
  it('вход только записью из MANAGER_ACCOUNTS; роль одна, профиль без данных пациентов', async () => {
    const { call, login } = await makeApp();
    const ok = await login('manager', MANAGER_PHONE, MANAGER_PASSWORD);
    expect(ok.status).toBe(200);
    expect(ok.json.data.roles).toEqual(['manager']);
    expect(ok.json.data.activeRole).toBe('manager');
    const me = await call('GET', '/me', undefined, ok.json.data.accessToken);
    expect(me.json.data.manager).toMatchObject({ tenantId: 'md' });
    expect(me.json.data.patient).toBeUndefined();
    expect(me.json.data.doctor).toBeUndefined();
    expect((await login('manager', MANAGER_PHONE, 'wrong-password-1')).status).toBe(401);
    expect((await login('manager', '77000000091', MANAGER_PASSWORD)).status).toBe(401);
    // Пароль меняется только секретом шлюза.
    expect((await call('POST', '/auth/password', { currentPassword: MANAGER_PASSWORD, newPassword: 'Another-pass-99' }, ok.json.data.accessToken)).status).toBe(403);
    // По коду и быстрым демо-входом руководитель не входит.
    expect((await call('POST', '/auth/otp', { role: 'manager', phone: MANAGER_PHONE })).status).toBe(400);
    expect((await call('POST', '/auth/demo', { role: 'manager' })).status).toBe(400);
  });

  it('врач и пациент не получают роль: ни своим паролем, ни паролем руководителя, ни по номеру врача', async () => {
    const { login, call } = await makeApp();
    // Тот же номер, что у врача MyDoc: запись есть в MANAGER_ACCOUNTS, но вход отклонён.
    expect((await login('manager', DOCTOR_PHONE, MANAGER_PASSWORD)).status).toBe(401);
    expect((await login('manager', DOCTOR_PHONE, 'demo-pass')).status).toBe(401);
    expect((await login('manager', PATIENT_PHONE, 'demo-pass')).status).toBe(401);
    // Врач по-прежнему входит только врачом.
    const d = await login('doctor', DOCTOR_PHONE, 'demo-pass');
    expect(d.json.data.roles).toEqual(['doctor']);
    expect((await call('GET', '/manager/clinic-intelligence', undefined, d.json.data.accessToken)).status).toBe(404);
  });

  it('без testStand роль не выдаётся, номер демо-аккаунта из секрета отбрасывается', async () => {
    const closed = await makeApp({}, false);
    expect((await closed.login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).status).toBe(401);
    const demoNumber = await makeApp({ MANAGER_ACCOUNTS: JSON.stringify([{ phone: PATIENT_PHONE, tenantId: 'md', hash: await hashPassword(MANAGER_PASSWORD) }, { phone: MANAGER_PHONE, tenantId: 'nope', hash: await hashPassword(MANAGER_PASSWORD) }]) });
    expect((await demoNumber.login('manager', PATIENT_PHONE, MANAGER_PASSWORD)).status).toBe(401);
    expect((await demoNumber.login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).status).toBe(401);
  });

  it('блокировка после 5 неверных паролей действует и на верный пароль', async () => {
    const { login } = await makeApp();
    for (let i = 0; i < 5; i++) expect((await login('manager', MANAGER_PHONE, 'wrong-password-1')).status).toBe(401);
    expect((await login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).status).toBe(429);
  });

  it('пациент и гость: 404 и 401 на маршрут руководителя', async () => {
    const { call, login } = await makeApp();
    const p = await login('patient', PATIENT_PHONE, 'demo-pass');
    expect((await call('GET', '/manager/clinic-intelligence', undefined, p.json.data.accessToken)).status).toBe(404);
    expect((await call('GET', '/manager/clinic-intelligence')).status).toBe(401);
  });

  it('руководитель получает 404 на маршруты пациента и врача с медданными', async () => {
    const { call, login } = await makeApp();
    const t = (await login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/patient/appointments'],
      ['GET', '/patient/protocols'],
      ['GET', '/patient/payments'],
      ['GET', '/patient/care-steps?branchId=2'],
      ['GET', '/patient/documents'],
      ['POST', '/patient/appointments', { branchId: 2 }],
      ['GET', '/doctor/branches'],
      ['GET', '/doctor/patients/1001?branchId=2'],
      ['GET', '/doctor/care-gaps?branchId=2'],
      ['GET', '/clinic/metrics?branchId=2'],
      ['GET', '/doctor/schedule?branchId=2&date=2026-12-14'],
      ['POST', '/doctor/care-steps/confirm', { steps: [] }],
    ];
    for (const [m, path, body] of routes) {
      const r = await call(m, path, body, t);
      expect(r.status, `${m} ${path}`).toBe(404);
      expect(JSON.stringify(r.json)).not.toContain('Пациентова');
    }
  });

  it('дашборд: числа считаются один раз на шаг, у каждого числа источник и период', async () => {
    const { call, login } = await makeApp();
    const t = (await login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    const r = await call('GET', '/manager/clinic-intelligence?period=7d', undefined, t);
    expect(r.status).toBe(200);
    expect(r.json.meta.source).toBe('local');
    const d = r.json.data;
    expect(d.contour).toEqual({ testStand: true, mode: 'real' });
    expect(d.origin).toMatchObject({ funnel: 'app', schedule: 'mydoc' });
    expect(d.limits).toContain('app_steps_not_mis');
    expect(d.period).toMatchObject({ key: '7d', from: '2026-12-08', to: '2026-12-14' });
    // Воронка: A…I созданы 12.12; F, G не подтверждены; запись есть у A (предстоящая) и E (состоялась).
    expect(d.funnel.recommended.value).toBe(9);
    expect(d.funnel.confirmed.value).toBe(7);
    expect(d.funnel.booked.value).toBe(2);
    expect(d.funnel.attended.value).toBe(1);
    // Отмена одна на два шага одной услуги — одна отмена, а не две; неявка одна; запись заново по A — восстановленный визит.
    expect(d.lostVisits).toMatchObject({ cancelled: { value: 1 }, noShow: { value: 1 }, recovered: { value: 1 } });
    // Незакрытые: B просрочен больше 14 дней, C — скоро (до 21.12), D — позже; H условный; I без услуги не отслеживается.
    expect(d.openSteps).toMatchObject({ overdueOver14: { value: 1 }, overdue: { value: 0 }, dueSoon: { value: 1 }, later: { value: 1 }, conditional: { value: 1 } });
    // Потенциал: B + C (5000 каждый) + D (7000) = 17000, один раз на шаг; это оценка, не выручка.
    expect(d.potential).toMatchObject({ value: 17000, steps: 3, currency: 'KZT', kind: 'estimate_not_revenue', source: 'live' });
    expect(d.returning).toMatchObject({ patients: { value: 1 }, returned: { value: 1 } });
    // Загрузка: филиал А — запись 20.12 (1,5 ч... 30 мин) и график 15.12 (3 ч; день со status_day 0 не считается).
    const a = d.schedule.find((x: any) => x.branchId === 2);
    expect(a.appointments.value).toBe(1);
    expect(a.capacityHours.value).toBe(3);
    expect(a.bookedHours.value).toBe(0.5);
    expect(a.freeHours.value).toBe(2.5);
    expect(a.loadPct.value).toBe(17);
    expect(d.schedule.find((x: any) => x.branchId === 19).capacityHours.value).toBe(0);
    // Каждое число — с источником и периодом.
    const metrics: any[] = [];
    const walk = (v: any) => { if (v && typeof v === 'object') { if ('scope' in v && 'source' in v && 'value' in v) metrics.push(v); else Object.values(v).forEach(walk); } };
    walk(d.funnel); walk(d.lostVisits); walk(d.openSteps); walk(d.returning); walk(d.schedule);
    expect(metrics.length).toBeGreaterThan(20);
    for (const m of metrics) {
      expect(['live', 'local']).toContain(m.source);
      expect(['period', 'now', 'ahead']).toContain(m.scope);
      expect(Number.isFinite(m.value)).toBe(true);
    }
  });

  it('в ответе нет персональных данных и идентификаторов', async () => {
    const { call, login } = await makeApp();
    const t = (await login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    const r = await call('GET', '/manager/clinic-intelligence?period=30d', undefined, t);
    const text = JSON.stringify(r.json);
    for (const bad of ['Пациентова', 'Анна', PATIENT_PHONE, DOCTOR_PHONE, MANAGER_PHONE, '123456789012', '1001', 'patientId', 'stepId', 'step:', 'local:p1', 'Врач Тестовый', 'phone', 'iin', 'fio', 'quote']) {
      expect(text, bad).not.toContain(bad);
    }
  });

  it('фильтры: период и филиал проверяются, чужой филиал — 404', async () => {
    const { call, login } = await makeApp();
    const t = (await login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    expect((await call('GET', '/manager/clinic-intelligence?period=90d', undefined, t)).status).toBe(400);
    expect((await call('GET', '/manager/clinic-intelligence?branchId=777', undefined, t)).status).toBe(404);
    const b19 = await call('GET', '/manager/clinic-intelligence?branchId=19', undefined, t);
    expect(b19.status).toBe(200);
    expect(b19.json.data.branchId).toBe(19);
    expect(b19.json.data.schedule.map((x: any) => x.branchId)).toEqual([19]);
    expect(b19.json.data.funnel.recommended.value).toBe(0);
    expect(b19.json.data.potential.value).toBe(0);
  });
});

describe('Кабинет руководителя: синтетический сценарий по умолчанию', () => {
  const synth = async (query: string) => {
    const { call, login } = await makeApp({ MANAGER_REAL_DATA: '0' });
    const t = (await login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    const before = fetchCalls;
    const r = await call('GET', `/manager/clinic-intelligence${query}`, undefined, t);
    return { r, calls: fetchCalls - before, call, t };
  };

  it('MyDoc не вызывается, ответ помечен как синтетика, шаги шлюза не читаются', async () => {
    const { r, calls } = await synth('?period=30d');
    expect(r.status).toBe(200);
    expect(calls).toBe(0);
    expect(r.json.meta.source).toBe('mock');
    expect(r.json.data.contour).toEqual({ testStand: true, mode: 'synthetic' });
    expect(r.json.data.limits).toContain('synthetic_only');
    expect(r.json.data.synthetic.kind).toBe('synthetic_scenario');
    expect(r.json.data.branches.map((b: { branchId: number }) => b.branchId)).toEqual([101, 102, 103]);
    // Реальные шаги из хранилища (A…I, 17000 тг потенциала) в синтетику не попадают.
    expect(r.json.data.potential.source).toBe('mock');
    expect(r.json.data.potential.kind).toBe('estimate_not_revenue');
    expect(r.json.data.synthetic.lossEstimate.kind).toBe('estimate_not_revenue');
  });

  it('детерминирован, воронка монотонна, сумма по филиалам равна «Все филиалы»', async () => {
    const a = (await synth('?period=7d')).r.json.data;
    const b = (await synth('?period=7d')).r.json.data;
    expect({ ...a, generatedAt: 0 }).toEqual({ ...b, generatedAt: 0 });
    const f = a.funnel;
    expect(f.recommended.value).toBeGreaterThan(f.confirmed.value);
    expect(f.confirmed.value).toBeGreaterThan(f.booked.value);
    expect(f.booked.value).toBeGreaterThan(f.attended.value);
    expect(a.lostVisits.recovered.value).toBeLessThanOrEqual(a.lostVisits.cancelled.value + a.lostVisits.noShow.value);
    expect(a.returning.returned.value).toBeLessThanOrEqual(a.returning.patients.value);
    const parts = await Promise.all([101, 102, 103].map(async (id) => (await synth(`?period=7d&branchId=${id}`)).r.json.data));
    const total = (pick: (d: any) => number) => parts.reduce((s, d) => s + pick(d), 0);
    expect(total((d) => d.funnel.booked.value)).toBe(f.booked.value);
    expect(total((d) => d.lostVisits.noShow.value)).toBe(a.lostVisits.noShow.value);
    expect(total((d) => d.synthetic.lossEstimate.value)).toBe(a.synthetic.lossEstimate.value);
    expect(a.synthetic.routes.reduce((s: number, x: any) => s + x.booked, 0)).toBe(f.booked.value);
    expect(a.synthetic.services.reduce((s: number, x: any) => s + x.bookings, 0)).toBe(f.booked.value);
    expect(a.synthetic.trend.days).toHaveLength(7);
    expect(a.synthetic.trend.booked.reduce((s: number, x: number) => s + x, 0)).toBe(f.booked.value);
    expect(a.synthetic.freeWindows).toHaveLength(7);
    const free = a.synthetic.specialists.reduce((s: number, x: any) => s + x.freeHours, 0);
    expect(Math.abs(free - a.schedule.reduce((s: number, x: any) => s + x.freeHours.value, 0))).toBeLessThan(0.5);
    expect(parts[0].branchId).toBe(101);
    expect(parts[0].schedule).toHaveLength(1);
  });

  it('периоды различаются; настоящий и чужой филиал MyDoc — 404; права прежние', async () => {
    const d7 = (await synth('?period=7d')).r.json.data;
    const d30 = (await synth('?period=30d')).r.json.data;
    expect(d30.synthetic.trend.days).toHaveLength(30);
    expect(d30.funnel.booked.value).toBeGreaterThan(d7.funnel.booked.value);
    expect((await synth('?branchId=2')).r.status).toBe(404);
    expect((await synth('?period=90d')).r.status).toBe(400);
    const { call } = await makeApp({ MANAGER_REAL_DATA: '0' });
    expect((await call('GET', '/manager/clinic-intelligence')).status).toBe(401);
  });

  it('без персональных данных; реальный режим включается только MANAGER_REAL_DATA=1', async () => {
    const text = JSON.stringify((await synth('?period=30d')).r.json);
    for (const bad of ['Пациентова', PATIENT_PHONE, DOCTOR_PHONE, MANAGER_PHONE, '123456789012', 'patientId', 'stepId', 'local:p1']) expect(text, bad).not.toContain(bad);
    const { call, login } = await makeApp({ MANAGER_REAL_DATA: '0' });
    const tok = (await login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    expect((await call('GET', '/manager/clinic-intelligence', undefined, tok)).json.data.contour.mode).toBe('synthetic');
    const real = await makeApp();
    const t2 = (await real.login('manager', MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    expect((await real.call('GET', '/manager/clinic-intelligence', undefined, t2)).json.data.contour.mode).toBe('real');
  });
});

describe('aggregateSteps', () => {
  const window = periodWindow('7d', NOW);
  const base = { prices: new Map([['2:20', 5000], ['2:30', 7000]]), branchId: null, window, nowMs: NOW };

  it('дубль шага в хранилище считается один раз; потенциал не удваивается', () => {
    const b = STEPS.find((s) => s.id === 'B')!;
    const once = aggregateSteps({ ...base, steps: [b], journalByPatient: new Map([[1001, JOURNAL]]) });
    const twice = aggregateSteps({ ...base, steps: [b, { ...b }], journalByPatient: new Map([[1001, JOURNAL]]) });
    expect(twice.potential.value).toBe(once.potential.value);
    expect(twice.funnel.recommended.value).toBe(1);
  });

  it('две записи на одну услугу закрывают два шага, одна запись — только один', () => {
    const mk = (id: string, due: string) => step(id, { service: 40, dueTo: due });
    const one = aggregateSteps({ ...base, steps: [mk('X', '2026-12-30'), mk('Y', '2026-12-31')], journalByPatient: new Map([[1001, [row(41, { service: 40, day: '2026-12-13', status: 2 })]]]) });
    expect(one.funnel.attended.value).toBe(1);
    expect(one.openSteps.later.value + one.openSteps.dueSoon.value).toBe(1);
    const two = aggregateSteps({ ...base, steps: [mk('X', '2026-12-30'), mk('Y', '2026-12-31')], journalByPatient: new Map([[1001, [row(41, { service: 40, day: '2026-12-13', status: 2 }), row(42, { service: 40, day: '2026-12-12', status: 2 })]]]) });
    expect(two.funnel.attended.value).toBe(2);
    expect(two.potential.value).toBe(0);
  });
  it("шаги синтетического демо-приёма Nexus не попадают в аналитику руководителя", async () => {
    const { call, login, store } = await makeApp();
    const demo = "local:demo-0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
    for (const id of ["DX1", "DX2", "DX3"]) store.set(CARE_STEPS, id, step(id, { service: 30, protocolId: demo, dueTo: "2026-11-01" }));
    const t = (await login("manager", MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    const d = (await call("GET", "/manager/clinic-intelligence?period=7d", undefined, t)).json.data;
    expect(d.funnel.recommended.value).toBe(9);
    expect(d.openSteps.overdueOver14.value).toBe(1);
    expect(d.potential.value).toBe(17000);
  });
  it("журналы читаются не больше чем у 12 пациентов; неучтённые не портят воронку и помечены", async () => {
    const { call, login, store } = await makeApp();
    for (let i = 0; i < 14; i++) store.set(CARE_STEPS, `P${i}`, step(`P${i}`, { service: 30, patientId: 5000 + i, updatedAt: `2026-12-13T0${i % 10}:00:00Z` }));
    const t = (await login("manager", MANAGER_PHONE, MANAGER_PASSWORD)).json.data.accessToken as string;
    const d = (await call("GET", "/manager/clinic-intelligence?period=7d", undefined, t)).json.data;
    expect(d.limits).toContain("patients_truncated");
    expect(d.funnel.confirmed.value).toBeLessThan(7 + 14);
  });
});
