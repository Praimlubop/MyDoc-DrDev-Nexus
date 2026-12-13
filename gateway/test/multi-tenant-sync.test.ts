import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry, type TenantConfig } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';

// Синтетические данные: две выдуманные клиники-подписчика, телефоны и имена вымышлены.
const SECRET = 'q'.repeat(32);
const PHONE = '77000000031';
const SECOND: TenantConfig = { ...TENANTS[0], id: 'c2', name: 'Вторая клиника', tokenEnv: 'MYDOC_TOKEN_C2', branchAccents: { 50: '#0F8A7E' }, branchAddresses: { 50: 'ул. Синтетическая, 1' } };
const DAY = (iso: string) => Date.parse(iso + 'T00:00:00Z') / 1000 - 5 * 3600;

interface World { branches: Array<{ id: number; name: string }>; services: string[]; patientId: number; journal: Array<{ id: number; status: number; day: number; rec_status?: number }> }

function fake(w: World): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    const q = url.searchParams;
    let data: unknown = [];
    if (path === 'branches') data = w.branches.map((b) => ({ ...b, short_name: b.name, director: '', bin: '' }));
    if (path === 'bookingservices') data = { categories: [], services: w.services.map((name, i) => ({ id: 100 + i, cat_id: 1, branch_id: Number(q.get('branch_id')), name, cost: 1000, minCost: 1000, maxCost: 1000, duration: 1800, isonline: 1, status: 1, slots_count: 1, max_window: 30, first_date: null })) };
    if (path === 'patients') data = q.get('phone') === PHONE || q.get('id') === String(w.patientId) ? [{ id: w.patientId, branch_id: w.branches[0].id, fio: 'Пациент Синтетический', dob: '01.01.1990', sex: 1, phone: PHONE, iin: null, online_access: 1, last_update_time: '' }] : [];
    if (path === 'journal') data = w.journal.filter((r) => !q.get('patient_id') || q.get('patient_id') === String(w.patientId)).map((r) => ({
      id: r.id, patient_id: w.patientId, master_id: 437, branch_id: w.branches[0].id, day: r.day, timefrom: 36000, timeto: 37800, status: r.status, rec_status: r.rec_status ?? 1, dateadd: 0, comment: null, last_update_time: '',
      details: [{ detail_id: r.id, service_id: 100, cost: 1000, serv_cost: 1000, duration: 1800, detail_status: 1 }],
    }));
    if (path === 'users') data = [{ id: 437, fullname: 'Врач Синтетический', username: '77000000039' }];
    return new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data }), { status: 200 });
  };
}

function setup() {
  let now = (DAY('2030-03-01') + 12 * 3600) * 1000;
  const a: World = { branches: [{ id: 2, name: 'Первая · Центр' }], services: ['ОАК'], patientId: 501, journal: [{ id: 9001, status: 1, day: DAY('2030-03-05') }] };
  const b: World = { branches: [{ id: 50, name: 'Вторая · Север' }], services: ['УЗИ почек'], patientId: 777, journal: [{ id: 9101, status: 1, day: DAY('2030-03-06') }] };
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'tok-a', MYDOC_TOKEN_C2: 'tok-b' }, [TENANTS[0], SECOND], (token) =>
    new MyDocClient({ token, minIntervalMs: 0, fetchImpl: fake(token === 'tok-a' ? a : b), now: () => now }));
  const app = createApp({ SESSION_SECRET: SECRET, DEMO_MODE: '1', DEMO_PASSWORD: 'demo-pass', DEMO_PHONES: PHONE, DEMO_PATIENT_PHONE: PHONE }, { registry, store: new Store(), now: () => now });
  const call = async (path: string, token?: string, init: RequestInit = {}) => {
    const res = await app.request(`/v1${path}`, { ...init, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { a, b, call, advance: (ms: number) => { now += ms; } };
}

describe('несколько клиник в одном приложении (R01, R11, R46)', () => {
  it('клиники обоих подписчиков в одном списке, услуги — из своей МИС', async () => {
    const { call } = setup();
    const clinics = (await call('/clinics')).json.data as any[];
    expect(clinics.map((c) => [c.tenantId, c.branchId])).toEqual([['md', 2], ['c2', 50]]);
    expect(clinics[1].address).toBe('ул. Синтетическая, 1');
    expect(((await call('/clinics/50/services')).json.data.services as any[]).map((s) => s.name)).toEqual(['УЗИ почек']);
    expect(((await call('/clinics/2/services')).json.data.services as any[]).map((s) => s.name)).toEqual(['ОАК']);
  });

  it('пациент с карточками в двух клиниках видит записи обеих, у каждой — своя клиника', async () => {
    const { call } = setup();
    const token = (await call('/auth/demo', undefined, { method: 'POST', body: JSON.stringify({ role: 'patient' }) })).json.data.accessToken;
    const list = (await call('/patient/appointments', token)).json.data as any[];
    expect(list.map((x) => [x.tenantId, x.branchId, x.id]).sort()).toEqual([['c2', 50, 9101], ['md', 2, 9001]]);
    const onlySecond = (await call('/patient/appointments?branchId=50', token)).json.data as any[];
    expect(onlySecond.map((x) => x.id)).toEqual([9101]);
  });
});

describe('изменения в МИС видны в приложении (R45)', () => {
  it('отмена записи в MyDoc появляется после истечения кэша (60 с), без перезапуска', async () => {
    const { a, call, advance } = setup();
    const token = (await call('/auth/demo', undefined, { method: 'POST', body: JSON.stringify({ role: 'patient' }) })).json.data.accessToken;
    const before = (await call('/patient/appointments?branchId=2', token)).json.data as any[];
    expect(before.map((x) => [x.id, x.status])).toEqual([[9001, 'waiting']]);
    a.journal[0].rec_status = 0; // регистратура отменила запись в МИС
    a.journal.push({ id: 9002, status: 1, day: DAY('2030-03-07') }); // и записала пациента на другой день
    advance(61_000);
    const after = (await call('/patient/appointments?branchId=2', token)).json.data as any[];
    expect(after.map((x) => [x.id, x.status])).toEqual([[9002, 'waiting']]); // отменённая ушла из предстоящих, новая появилась
  });
});
