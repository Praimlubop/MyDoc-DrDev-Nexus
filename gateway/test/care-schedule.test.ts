import { scheduleTuning } from '../src/routes/schedule.ts';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';
import { GAP_MIN, buildSchedule, orderSteps, planVariant, type Offer, type ScheduleStep } from '../src/care/schedule.ts';

/* ───────────── Чистая часть: данные синтетические ───────────── */

const NOW = Date.parse('2030-01-05T07:00:00Z'); // 12:00 по Алматы, 2030-01-05
const step = (id: string, extra: Partial<ScheduleStep> = {}): ScheduleStep => ({
  id, title: `Шаг ${id}`, serviceId: 1, serviceName: 'Услуга', branchId: 2, dueFrom: null, dueTo: '2030-01-20', overdue: false, after: [], ...extra,
});
/** Окна 10:00–13:00 и 15:00–17:00 в указанные дни одним врачом. */
const offer = (day: string, durationMin = 30, doctorId = 1): Offer => ({
  day, doctorId, doctorName: `Врач ${doctorId}`, durationMin, windows: [{ from: 600, to: 780 }, { from: 900, to: 1020 }],
});
const days = ['2030-01-06', '2030-01-07', '2030-01-08', '2030-01-09'];
const offersFor = (ids: string[], list: string[] = days, durationMin = 30) => new Map(ids.map((id) => [id, list.map((d) => offer(d, durationMin))]));
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

describe('Nexus Smart Schedule — подбор слотов', () => {
  it('порядок врача соблюдается: зависимый шаг строго позже всех предшественников, в другой день', () => {
    const steps = [step('c', { after: ['a', 'b'], dueTo: '2030-01-09' }), step('a'), step('b')];
    const { variants } = buildSchedule({ steps, offers: offersFor(['a', 'b', 'c']), nowMs: NOW });
    for (const v of variants) {
      const at = (id: string) => v.visits.find((x) => x.stepId === id)!.day;
      expect(at('c') > at('a')).toBe(true);
      expect(at('c') > at('b')).toBe(true);
      expect(v.notes.join(' ')).toMatch(/результаты нужны до приёма/);
    }
    expect(orderSteps(steps).map((s) => s.id).indexOf('c')).toBe(2);
  });

  it('предшественник без окон — зависимый шаг не планируем, причина названа', () => {
    const steps = [step('a'), step('c', { after: ['a'] })];
    const offers = new Map([['c', days.map((d) => offer(d))]]);
    const { variants, unplaced } = buildSchedule({ steps, offers, nowMs: NOW });
    expect(variants).toEqual([]);
    expect(unplaced.map((u) => [u.stepId, u.reason])).toEqual([['a', 'no_slots'], ['c', 'dependency']]);
  });

  it('шаг, ждущий не запланированный (условный) шаг, не планируется', () => {
    const steps = [step('c', { after: ['x'] })];
    const { unplaced } = buildSchedule({ steps, offers: offersFor(['c']), blocked: new Map([['x', 'Анализ при условии']]), nowMs: NOW });
    expect(unplaced[0]).toMatchObject({ stepId: 'c', reason: 'dependency' });
    expect(unplaced[0].text).toContain('Анализ при условии');
  });

  it('предшественник уже записан — зависимый шаг не раньше следующего дня после его записи', () => {
    const steps = [step('c', { after: ['gone'], afterBookedDay: '2030-01-07' })];
    const { variants } = buildSchedule({ steps, offers: offersFor(['c']), nowMs: NOW });
    expect(variants[0].visits[0].day).toBe('2030-01-08');
  });

  it('визиты одного дня не пересекаются, между ними не меньше 15 минут, окна врача соблюдены', () => {
    const steps = ['a', 'b', 'c', 'd'].map((id) => step(id));
    const one = ['2030-01-06'];
    const { variants } = buildSchedule({ steps, offers: offersFor(['a', 'b', 'c', 'd'], one, 45), nowMs: NOW });
    for (const v of variants) {
      const list = [...v.visits].sort((x, y) => toMin(x.timeFrom) - toMin(y.timeFrom));
      for (let i = 1; i < list.length; i++) expect(toMin(list[i].timeFrom) - toMin(list[i - 1].timeTo)).toBeGreaterThanOrEqual(GAP_MIN);
      for (const x of list) {
        const inWindow = (toMin(x.timeFrom) >= 600 && toMin(x.timeTo) <= 780) || (toMin(x.timeFrom) >= 900 && toMin(x.timeTo) <= 1020);
        expect(inWindow).toBe(true);
        expect(toMin(x.timeTo) - toMin(x.timeFrom)).toBe(45);
      }
    }
  });

  it('fewest_trips даёт не больше дней, чем fastest, и собирает визиты в один день', () => {
    // a — только 06-е и 08-е, b — только 07-е и 08-е: быстрее — два дня, меньше поездок — один (08-е).
    const steps = [step('a'), step('b')];
    const offers = new Map([
      ['a', [offer('2030-01-06'), offer('2030-01-08')]],
      ['b', [offer('2030-01-07'), offer('2030-01-08')]],
    ]);
    const { variants } = buildSchedule({ steps, offers, nowMs: NOW });
    const fast = variants.find((v) => v.key === 'fastest')!;
    const few = variants.find((v) => v.key === 'fewest_trips')!;
    expect(fast.trips).toBe(2);
    expect(few.trips).toBe(1);
    expect(few.trips).toBeLessThanOrEqual(fast.trips);
    expect(few.visits).toHaveLength(2);
  });

  it('fastest — самое раннее окно; ближайшее время не раньше «сейчас + 2 часа»', () => {
    const steps = [step('a')];
    const today = '2030-01-05';
    const { variants } = buildSchedule({ steps, offers: new Map([['a', [offer(today), offer('2030-01-06')]]]), nowMs: NOW });
    // Сейчас 12:00: ближайшее — 14:00 из окна 15:00? Окно 10–13 уже не подходит, окно 15–17 начинается с 15:00 (≥ 14:00).
    expect(variants[0].visits[0]).toMatchObject({ day: today, timeFrom: '15:00' });
  });

  it('сроки врача: не раньше dueFrom, не позже dueTo; нет окна в сроке — шаг не планируется', () => {
    const steps = [step('a', { dueFrom: '2030-01-08', dueTo: '2030-01-08' }), step('b', { dueFrom: '2030-01-08', dueTo: '2030-01-08' })];
    const offers = new Map([
      ['a', days.map((d) => offer(d))],
      ['b', [offer('2030-01-06'), offer('2030-01-09')]], // в срок (08-е) окон нет
    ]);
    const { variants, unplaced } = buildSchedule({ steps, offers, nowMs: NOW });
    for (const v of variants) for (const x of v.visits) expect(x.day).toBe('2030-01-08');
    expect(variants[0].visits.map((x) => x.stepId)).toEqual(['a']);
    expect(unplaced.map((u) => [u.stepId, u.reason])).toEqual([['b', 'no_slots']]);
  });

  it('просроченный шаг ставится как можно раньше с пометкой «срок прошёл, уточните у врача»', () => {
    const steps = [step('a', { overdue: true, dueTo: '2030-01-01' })];
    const { variants } = buildSchedule({ steps, offers: offersFor(['a']), nowMs: NOW });
    expect(variants[0].visits[0].day).toBe('2030-01-06');
    expect(variants[0].notes.join(' ')).toContain('срок уже прошёл, уточните у врача');
  });

  it('convenient строится только с prefer и выбирает нужную часть дня; цена не участвует', () => {
    const steps = [step('a')];
    const base = { steps, offers: offersFor(['a']), nowMs: NOW };
    expect(buildSchedule(base).variants.map((v) => v.key)).toEqual(['fastest', 'fewest_trips']);
    const aft = buildSchedule({ ...base, prefer: 'afternoon' }).variants.find((v) => v.key === 'convenient')!;
    expect(toMin(aft.visits[0].timeFrom)).toBeGreaterThanOrEqual(12 * 60);
    expect(aft.visits[0].day).toBe('2030-01-06');
    const eve = buildSchedule({ ...base, prefer: 'evening' }).variants.find((v) => v.key === 'convenient')!;
    expect(eve.notes.join(' ')).toMatch(/окон нет, поставлено ближайшее/); // вечерних окон нет — честно говорим
  });

  it('при нескольких врачах выбор не зависит от порядка и цены: раньше время, затем меньший номер', () => {
    const o = new Map([['a', [offer('2030-01-06', 30, 9), offer('2030-01-06', 30, 4)]]]);
    const { variants } = buildSchedule({ steps: [step('a')], offers: o, nowMs: NOW });
    expect(variants[0].visits[0].doctorId).toBe(4);
  });

  it('детерминированность: два вызова дают одно и то же', () => {
    const steps = [step('a'), step('b', { after: ['a'] }), step('c')];
    const i = { steps, offers: offersFor(['a', 'b', 'c']), nowMs: NOW, prefer: 'morning' as const };
    expect(JSON.stringify(buildSchedule(i))).toBe(JSON.stringify(buildSchedule(i)));
    expect(planVariant(i, 'fastest').visits.length).toBe(3);
  });
});

/* ───────────── Через шлюз с поддельным MyDoc ───────────── */

const SECRET = 'z'.repeat(32);
const OWNER = '77000000021';
const OTHER = '77000000022';
const DOCTOR = '77000000023';
const DAY = (iso: string) => Date.parse(iso + 'T00:00:00Z') / 1000 - 5 * 3600;
const D0 = DAY('2030-01-05');

function ser(v: unknown): string {
  if (typeof v === 'string') return `s:${Buffer.byteLength(v, 'utf8')}:"${v}";`;
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v as object);
  return `a:${entries.length}:{${entries.map(([k, x]) => (typeof k === 'number' ? `i:${k};` : ser(k)) + ser(x)).join('')}}`;
}
const field = (label: string, type: string, value: string) => [label, type, '', '0', '0', value];
const seeing = (id: number, patientId: number, rec: string) => ({
  id, patient_id: patientId, user_id: 437, create_date: D0 + 10 * 3600 + 1200, status: 1, token: 'x', branch_id: 2, last_update_time: '',
  details: [
    { detail_id: id * 10 + 1, group_num: 1, group_name: 'Прием кардиолога', data: ser([field('Жалобы', 'textarea', 'Синтетическая жалоба')]) },
    { detail_id: id * 10 + 2, group_num: 2, group_name: 'Рекомендации', data: ser([field('', 'textarea', rec)]) },
  ],
});
const jr = (id: number, patientId: number, master: number, day: number, status: number, serviceId: number) => ({
  id, patient_id: patientId, master_id: master, branch_id: 2, day, timefrom: 36000, timeto: 37800, status, rec_status: 1, dateadd: 0, comment: null, last_update_time: '',
  details: [{ detail_id: id, service_id: serviceId, cost: 0, serv_cost: 0, duration: 1800, detail_status: 1 }],
});
const bsvc = (id: number, name: string, cost: number) => ({ id, cat_id: 1, branch_id: 2, name, cost, minCost: cost, maxCost: cost, duration: 1800, isonline: 1, status: 1, slots_count: 5, max_window: 30, first_date: null });

let seeings: ReturnType<typeof seeing>[];
let journal: ReturnType<typeof jr>[];
let nowMs: number;
let calls: string[];
let delayMs = 0;
const AVAIL_DATES = ['2030-01-16', '2030-01-17', '2030-01-18', '2030-01-22'];

function fakeFetch(): typeof fetch {
  return async (input, init) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    const q = url.searchParams;
    let data: unknown = [];
    if (path === 'patients') {
      const all = [
        { id: 3001, branch_id: 2, fio: 'Пациент Один', dob: '01.01.1980', sex: 1, phone: OWNER, iin: null, online_access: 1, last_update_time: '' },
        { id: 3002, branch_id: 2, fio: 'Пациент Два', dob: '01.01.1981', sex: 0, phone: OTHER, iin: null, online_access: 1, last_update_time: '' },
      ];
      data = all.filter((p) => (!q.get('phone') || p.phone === q.get('phone')) && (!q.get('id') || String(p.id) === q.get('id')));
    }
    if (path === 'patientseeing') data = seeings;
    if (path === 'journal') data = journal.filter((r) => (!q.get('patient_id') || String(r.patient_id) === q.get('patient_id')) && (!q.get('id') || String(r.id) === q.get('id')) && (!q.get('master_id') || String(r.master_id) === q.get('master_id')));
    if (path === 'journalpayments') data = [];
    if (path === 'bookingservices') data = { categories: [], services: [bsvc(9419, 'ОАК', 2500), bsvc(9487, 'Консультация кардиолога', 12000), bsvc(9370, 'Консультация врача терапевта', 9000)] };
    if (path === 'bookingstaff') data = [{ id: 437, fullname: 'Врач Синтетический', position: 'Терапевт', photo: null, reviews_count: 0, rating: null, duration: null, cost: null, sort: null }];
    if (path === 'bookingavailability') {
      const date = q.get('datetime') || AVAIL_DATES[0];
      data = {
        date, date_ts: null, master_id: Number(q.get('staff_id')), service_ids: [Number(q.get('service_ids'))], min_duration: 1800,
        slots: AVAIL_DATES.includes(date) ? [{ from: 36000, to: 43200, from_time: '10:00', to_time: '12:00' }, { from: 50400, to_time: '16:00', from_time: '14:00', to: 57600 }] : [],
        available_dates: AVAIL_DATES,
      };
    }
    if (path === 'users') data = [{ id: 437, fullname: 'Врач Синтетический', username: DOCTOR }];
    if (path === 'userpositions') data = [{ id: 1, user_id: 437, pos_id: '5', branch_id: 2 }];
    if (path === 'positions') data = [{ id: 5, branch_id: 2, name: 'Кардиолог' }];
    if (path === 'worktime') data = q.get('doc_id') === '437' ? [{ branch_id: 2 }] : [];
    if (path === 'branches') data = [{ id: 2, name: 'Филиал', short_name: 'Ф', director: '', bin: '' }];
    return new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data }), { status: 200 });
  };
}

function makeApp() {
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, TENANTS, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fakeFetch(), now: () => nowMs }));
  const app = createApp({ SESSION_SECRET: SECRET, DEMO_MODE: '1', DEMO_PASSWORD: 'demo-pass', DEMO_PHONES: [OWNER, OTHER, DOCTOR].join(',') }, { registry, store: new Store(), now: () => nowMs });
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(`/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any, net: Number(res.headers.get('X-Upstream-Requests') ?? -1) };
  };
  const login = async (role: 'patient' | 'doctor', phone: string) => {
    const r = await app.request('/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role, phone, password: 'demo-pass' }) });
    return ((await r.json()) as any).data.accessToken as string;
  };
  return { call, login };
}

beforeEach(() => {
  nowMs = (D0 + 12 * 3600) * 1000;
  calls = [];
  delayMs = 0;
  scheduleTuning.budgetMs = 4500;
  seeings = [seeing(701, 3001, 'ОАК через 2 недели. Консультация терапевта с результатами анализов. При сохранении болей — консультация кардиолога.')];
  journal = [jr(801, 3001, 437, D0, 2, 9487)];
});

async function confirmed() {
  const ctx = makeApp();
  const doc = await ctx.login('doctor', DOCTOR);
  const sug = await ctx.call('POST', '/doctor/protocols/mydoc:701/care-steps/suggest', doc);
  const steps: any[] = sug.json.data;
  const lab = steps.find((s) => s.match?.serviceId === 9419);
  const consult = steps.find((s) => s.match?.serviceId === 9370);
  const cond = steps.find((s) => s.condition);
  await ctx.call('POST', '/doctor/care-steps/confirm', doc, {
    steps: [
      { id: lab.id, status: 'confirmed', dueFrom: '2030-01-16', dueTo: '2030-01-22' },
      { id: consult.id, status: 'confirmed', dueFrom: '2030-01-16', dueTo: '2030-01-22' },
      ...(cond ? [{ id: cond.id, status: 'confirmed' }] : []),
    ],
  });
  const pat = await ctx.login('patient', OWNER);
  return { ...ctx, pat, lab, consult, cond };
}

describe('GET /patient/care-schedule', () => {
  it('предлагает порядок по назначениям, анализ раньше приёма; условный шаг — в skipped; ничего не пишет', async () => {
    const { call, pat, lab, consult, cond } = await confirmed();
    calls.length = 0;
    const res = await call('GET', '/patient/care-schedule?branchId=2', pat);
    expect(res.status).toBe(200);
    const plan = res.json.data;
    expect(plan.horizonDays).toBe(21);
    expect(plan.disclaimer).toContain('записываетесь вы');
    expect(plan.variants.map((v: any) => v.key)).toEqual(['fastest', 'fewest_trips']);
    const fast = plan.variants[0];
    const labVisit = fast.visits.find((v: any) => v.stepId === lab.id);
    const consultVisit = fast.visits.find((v: any) => v.stepId === consult.id);
    expect(labVisit).toMatchObject({ serviceId: 9419, branchId: 2, doctorId: 437, day: '2030-01-16', timeFrom: '10:00', timeTo: '10:30', durationMin: 30 });
    expect(consult.after).toBeTruthy(); expect(consultVisit.day > labVisit.day).toBe(true);
    expect(fast.trips).toBe(new Set(fast.visits.map((v: any) => v.day)).size);
    expect(cond).toBeTruthy(); expect(plan.skipped.find((x: any) => x.stepId === cond.id)).toMatchObject({ reason: 'clinical_condition' });
    // Только чтение, в пределах бюджета, без ФИО пациента.
    expect(calls.every((x) => x.startsWith('GET '))).toBe(true);
    expect(calls.length).toBeLessThanOrEqual(40);
    expect(JSON.stringify(plan)).not.toMatch(/Пациент Один|77000000021/);
    expect(res.json.meta.source).toBe('live');
  });

  it('prefer строит третий вариант; чужой филиал — 404; неверный prefer — 400; без входа — 401; врач — 403', async () => {
    const { call, pat, login } = await confirmed();
    const ok = await call('GET', '/patient/care-schedule?branchId=2&prefer=afternoon', pat);
    expect(ok.json.data.variants.map((v: any) => v.key)).toContain('convenient');
    expect((await call('GET', '/patient/care-schedule?branchId=999', pat)).status).toBe(404);
    expect((await call('GET', '/patient/care-schedule?branchId=2&prefer=night', pat)).status).toBe(400);
    expect((await call('GET', '/patient/care-schedule', pat)).status).toBe(400);
    expect((await call('GET', '/patient/care-schedule?branchId=2')).status).toBe(401);
    const doc = await login('doctor', DOCTOR);
    expect((await call('GET', '/patient/care-schedule?branchId=2', doc)).status).toBe(403);
  });

  it('другой пациент не видит чужие шаги: у него пустой план', async () => {
    const { call, login } = await confirmed();
    const other = await login('patient', OTHER);
    const res = await call('GET', '/patient/care-schedule?branchId=2', other);
    expect(res.json.data).toMatchObject({ variants: [], skipped: [] });
  });
});

describe('скорость и нагрузка на MyDoc', () => {
  it('фактических обращений мало, повторный запрос — из кэша без обращений к сети за окнами', async () => {
    const { call, pat } = await confirmed();
    calls.length = 0;
    const first = await call('GET', '/patient/care-schedule?branchId=2', pat);
    expect(first.json.data.partial).toBeUndefined();
    const count = (p: string) => calls.filter((x) => x.endsWith(' ' + p)).length;
    expect(count('bookingservices')).toBeLessThanOrEqual(1); // справочник мог лежать в кэше после подбора врача
    expect(count('bookingstaff')).toBeLessThanOrEqual(2); // по одному на услугу (ОАК, консультация), не на шаг и не на дату
    expect(count('bookingavailability')).toBeLessThanOrEqual(2 * 4); // 2 шага × 1 врач × не больше 1+3 дат
    expect(first.net).toBeGreaterThan(0);
    expect(first.net).toBeLessThanOrEqual(15);
    calls.length = 0;
    const second = await call('GET', '/patient/care-schedule?branchId=2', pat);
    expect(calls.filter((x) => /bookingservices|bookingstaff|bookingavailability/.test(x))).toEqual([]);
    expect(JSON.stringify(second.json.data.variants)).toBe(JSON.stringify(first.json.data.variants));
  });

  it('медленный MyDoc: partial с progress, повторный запрос добирает и отдаёт полный план', async () => {
    const { call, pat } = await confirmed();
    delayMs = 40;
    scheduleTuning.budgetMs = 100;
    calls.length = 0;
    const first = await call('GET', '/patient/care-schedule?branchId=2', pat);
    expect(first.status).toBe(200);
    expect(first.json.data.partial).toBe(true);
    expect(first.json.data.progress.done).toBeLessThanOrEqual(first.json.data.progress.total);
    expect(first.net).toBeLessThanOrEqual(40);
    let last = first;
    for (let i = 0; i < 12 && last.json.data.partial; i++) last = await call('GET', '/patient/care-schedule?branchId=2', pat);
    expect(last.json.data.partial).toBeUndefined();
    expect(last.json.data.variants[0].visits.length).toBe(2);
    expect(calls.every((x) => x.startsWith('GET '))).toBe(true);
  });

  it('single-flight: одинаковые одновременные запросы не запускают параллельный расчёт', async () => {
    const { call, pat } = await confirmed();
    delayMs = 5;
    calls.length = 0;
    const res = await Promise.all([1, 2, 3, 4].map(() => call('GET', '/patient/care-schedule?branchId=2', pat)));
    expect(res.every((x) => x.status === 200)).toBe(true);
    expect(new Set(res.map((x) => x.net)).size).toBe(1);
    expect(calls.filter((x) => /bookingservices$/.test(x)).length).toBeLessThanOrEqual(1);
    expect(calls.filter((x) => /bookingstaff$/.test(x)).length).toBeLessThanOrEqual(2);
    expect(calls.filter((x) => /bookingavailability$/.test(x)).length).toBeLessThanOrEqual(8); // один расчёт, а не четыре
  });
});
