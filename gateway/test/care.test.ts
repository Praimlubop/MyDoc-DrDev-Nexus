import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';
import { SemanticSearch, type EmbeddingProvider } from '../src/care/semantic.ts';

// Синтетические данные: телефоны, имена и тексты протоколов выдуманы.
const SECRET = 'z'.repeat(32);
const OWNER = '77000000021';
const OTHER = '77000000022';
const DOCTOR = '77000000023';
const DAY = (iso: string) => Date.parse(iso + 'T00:00:00Z') / 1000 - 5 * 3600; // полночь по Алматы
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
const jr = (id: number, patientId: number, master: number, day: number, status: number, serviceId: number, rec_status = 1) => ({
  id, patient_id: patientId, master_id: master, branch_id: 2, day, timefrom: 36000, timeto: 37800, status, rec_status, dateadd: 0, comment: null, last_update_time: '',
  details: [{ detail_id: id, service_id: serviceId, cost: 0, serv_cost: 0, duration: 1800, detail_status: 1 }],
});
const bsvc = (id: number, name: string, cost: number) => ({ id, cat_id: 1, branch_id: 2, name, cost, minCost: cost, maxCost: cost, duration: 1800, isonline: 1, status: 1, slots_count: 5, max_window: 30, first_date: null });

let seeings: ReturnType<typeof seeing>[];
let extraServices: ReturnType<typeof bsvc>[] = [];
const requests: string[] = [];
let payments: Array<{ id: number; client_id: number; record_id: number | null; money: number }> = [];
let journal: ReturnType<typeof jr>[];
let nowMs: number;
/** Кэш журнала в шлюзе — 60 с: «ждём» минуту, чтобы увидеть изменения в MyDoc. */
const tick = () => { nowMs += 61_000; };

function fakeFetch(): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    requests.push(path);
    const q = url.searchParams;
    let data: unknown = [];
    if (path === 'patients') {
      const all = [
        { id: 3001, branch_id: 2, fio: 'Пациент Один', dob: '01.01.1980', sex: 1, phone: OWNER, iin: null, online_access: 1, last_update_time: '' },
        { id: 3002, branch_id: 2, fio: 'Пациент Два', dob: '01.01.1981', sex: 0, phone: OTHER, iin: null, online_access: 1, last_update_time: '' },
      ];
      data = all.filter((p) => (!q.get('phone') || p.phone === q.get('phone')) && (!q.get('id') || String(p.id) === q.get('id')));
    }
    if (path === 'patientseeing') data = seeings; // фильтр API «не слушается»: шлюз обязан перепроверить
    if (path === 'journal') {
      data = journal.filter(
        (r) =>
          (!q.get('patient_id') || String(r.patient_id) === q.get('patient_id')) &&
          (!q.get('id') || String(r.id) === q.get('id')) &&
          (!q.get('master_id') || String(r.master_id) === q.get('master_id')),
      );
    }
    if (path === 'journalpayments') data = payments.filter((p) => !q.get('client_id') || String(p.client_id) === q.get('client_id'));
    if (path === 'bookingservices') data = { categories: [], services: [bsvc(9419, 'ОАК', 2500), bsvc(9487, 'Консультация кардиолога', 12000), bsvc(9370, 'Консультация врача терапевта', 9000), ...extraServices] };
    if (path === 'users') data = [{ id: 437, fullname: 'Врач Синтетический', username: DOCTOR }];
    if (path === 'userpositions') data = [{ id: 1, user_id: 437, pos_id: '5', branch_id: 2 }];
    if (path === 'positions') data = [{ id: 5, branch_id: 2, name: 'Кардиолог' }];
    if (path === 'worktime') data = q.get('doc_id') === '437' ? [{ branch_id: 2 }] : [];
    if (path === 'branches') data = [{ id: 2, name: 'Филиал', short_name: 'Ф', director: '', bin: '' }];
    return new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data }), { status: 200 });
  };
}

function makeApp(embeddings: EmbeddingProvider | null = null) {
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, TENANTS, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fakeFetch(), now: () => nowMs }));
  const app = createApp(
    { SESSION_SECRET: SECRET, DEMO_MODE: '1', DEMO_PASSWORD: 'demo-pass', DEMO_PHONES: [OWNER, OTHER, DOCTOR].join(','), DEMO_PATIENT_PHONE: OWNER, DEMO_DOCTOR_PHONE: DOCTOR },
    { registry, store: new Store(), now: () => nowMs, embeddings },
  );
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(`/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  const login = async (role: 'patient' | 'doctor', phone: string) => {
    const r = await app.request('/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role, phone, password: 'demo-pass' }) });
    return ((await r.json()) as any).data.accessToken as string;
  };
  /** Синтетический демо-случай (local:demo-…): единственный протокол, чей текст может уходить в BGE-M3. */
  const demoCase = async (recommendations: string) => {
    const r = await app.request('/v1/auth/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'doctor' }) });
    const doc = ((await r.json()) as any).data.accessToken as string;
    const created = await call('POST', '/doctor/demo-case', doc, { branchId: 2, recommendations });
    expect(created.status).toBe(200);
    return { doc, id: encodeURIComponent(created.json.data.id as string) };
  };
  return { call, login, demoCase };
}

beforeEach(() => {
  nowMs = (D0 + 12 * 3600) * 1000;
  extraServices = [];
  seeings = [
    seeing(701, 3001, 'ОАК через 2 недели. Консультация терапевта. Аторвастатин 20 мг 1 раз в день.'),
    seeing(703, 3002, 'ОАК через месяц'),
  ];
  journal = [
    jr(801, 3001, 437, D0, 2, 9487), // приём, на котором написан протокол 701
    jr(803, 3002, 999, D0, 1, 9370), // пациент 3002 к врачу 437 не записан
  ];
});

async function suggested() {
  const ctx = makeApp();
  const doc = await ctx.login('doctor', DOCTOR);
  const res = await ctx.call('POST', '/doctor/protocols/mydoc:701/care-steps/suggest', doc);
  return { ...ctx, doc, res };
}

describe('шаги после приёма (C-06/C-07)', () => {
  it('условный шаг несёт условие; «не стало шагом» — только врачу протокола, с причиной', async () => {
    seeings[0] = seeing(701, 3001, 'ЭКГ отменить. ОАК, ОАМ сданы. При сохранении болей — консультация невролога.');
    const { res, login, call, doc } = await suggested();
    expect(res.json.data.map((s: any) => [s.kind, s.condition])).toEqual([['specialist', 'При сохранении болей']]);
    const sk = await call('GET', '/doctor/protocols/mydoc:701/care-steps/skipped', doc);
    expect(sk.status).toBe(200);
    expect(sk.json.data.map((x: any) => x.status)).toEqual(['cancelled', 'completed', 'completed']);
    expect(sk.json.data[0]).toMatchObject({ quote: 'ЭКГ отменить', trigger: 'отменить' });
    // Пациент этот список не получает; протокол чужого пациента — 404.
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/doctor/protocols/mydoc:701/care-steps/skipped', pat)).status).toBe(403);
    expect((await call('GET', '/doctor/protocols/mydoc:703/care-steps/skipped', doc)).status).toBe(404);
  });

  it('предложение: цитата, срок, услуга; лекарства не попадают; пациент не видит неподтверждённое', async () => {
    const { res, login, call } = await suggested();
    expect(res.status).toBe(200);
    const steps = res.json.data;
    expect(steps.map((s: any) => s.title)).toEqual(['Общий анализ крови', 'Консультация терапевта']);
    expect(steps[0]).toMatchObject({ status: 'suggested', quote: 'ОАК через 2 недели', dueFrom: '2030-01-16', dueTo: '2030-01-22', match: { serviceId: 9419 } });
    expect(JSON.stringify(steps)).not.toMatch(/Аторвастатин|doctorId|suggested":\{/);
    expect(res.json.meta.source).toBe('local');
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/patient/care-steps', pat)).json.data).toEqual([]);
  });

  it('решение врача: подтверждено — пациенту видно, отклонено — нет; статус по журналу', async () => {
    const { res, login, call, doc } = await suggested();
    const [lab, consult] = res.json.data;
    const ok = await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed' }, { id: consult.id, status: 'dismissed' }] });
    expect(ok.status).toBe(200);
    let pat = await login('patient', OWNER);
    let plan = (await call('GET', '/patient/care-steps', pat)).json.data;
    expect(plan.map((s: any) => [s.id, s.status])).toEqual([[lab.id, 'confirmed']]);

    // Пациент записался (хоть через администратора) — шаг «есть запись».
    journal.push(jr(805, 3001, 500, DAY('2030-01-18'), 1, 9419));
    tick();
    plan = (await call('GET', '/patient/care-steps', pat)).json.data;
    expect(plan[0]).toMatchObject({ status: 'booked', appointmentId: 805 });

    // Отменённая запись не считается; после срока без записи — «просрочено».
    journal[journal.length - 1] = jr(805, 3001, 500, DAY('2030-01-18'), 1, 9419, 0);
    nowMs = (DAY('2030-01-25') + 12 * 3600) * 1000; // токен за это время истёк — входим заново
    pat = await login('patient', OWNER);
    plan = (await call('GET', '/patient/care-steps', pat)).json.data;
    expect(plan[0].status).toBe('overdue');

    // Визит состоялся — «выполнено».
    journal.push(jr(806, 3001, 500, DAY('2030-01-24'), 2, 9419));
    tick();
    plan = (await call('GET', '/patient/care-steps', pat)).json.data;
    expect(plan[0]).toMatchObject({ status: 'done', appointmentId: 806 });

    // Чужому пациенту план не виден.
    const other = await login('patient', OTHER);
    expect((await call('GET', '/patient/care-steps', other)).json.data).toEqual([]);
  });

  it('запись до подписи протокола и прошедшая запись без отметки «пришёл» шаг не закрывают', async () => {
    const { res, login, call, doc } = await suggested();
    const [lab] = res.json.data;
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed' }] });
    // Протокол подписан в 10:20; утренняя запись 10:00 того же дня — не ответ на рекомендацию.
    journal.push(jr(807, 3001, 500, D0, 1, 9419));
    tick();
    let pat = await login('patient', OWNER);
    expect((await call('GET', '/patient/care-steps', pat)).json.data[0]).toMatchObject({ status: 'confirmed', appointmentId: null });
    // Запись 06.01 прошла, в МИС не отмечено «пришёл» — это не «есть запись» и не «выполнено».
    journal.push(jr(808, 3001, 500, DAY('2030-01-06'), 1, 9419));
    nowMs = (DAY('2030-01-07') + 12 * 3600) * 1000;
    pat = await login('patient', OWNER);
    expect((await call('GET', '/patient/care-steps', pat)).json.data[0]).toMatchObject({ status: 'confirmed', appointmentId: null });
  });

  it('правки врача: срок и услуга проверяются по прайсу; повторный разбор не дублирует решённое', async () => {
    const { res, call, doc } = await suggested();
    const [lab, consult] = res.json.data;
    expect((await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed', serviceId: 1 }] })).status).toBe(400);
    expect((await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'done' }] })).status).toBe(400);
    expect((await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed', dueFrom: '2030-02-10', dueTo: '2030-02-01' }] })).status).toBe(400);
    expect((await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: 'step:nope', status: 'confirmed' }] })).status).toBe(404);
    // Ошибка во втором шаге не сохраняет первый.
    expect((await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: consult.id, status: 'confirmed' }, { id: lab.id, status: 'confirmed', serviceId: 1 }] })).status).toBe(400);
    expect((await call('GET', '/doctor/protocols/mydoc:701/care-steps', doc)).json.data.every((s: any) => s.status === 'suggested')).toBe(true);

    const edit = await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: consult.id, status: 'confirmed', serviceId: 9487, dueFrom: '2030-02-01', dueTo: '2030-02-10', title: 'Кардиолог: контроль' }] });
    expect(edit.json.data[0]).toMatchObject({ title: 'Кардиолог: контроль', dueReason: 'Срок выбран врачом.', match: { serviceId: 9487, confidence: 1 } });
    const again = await call('POST', '/doctor/protocols/mydoc:701/care-steps/suggest', doc);
    expect(again.json.data).toHaveLength(2);
    expect(again.json.data.filter((s: any) => s.status === 'confirmed').map((s: any) => s.id)).toEqual([consult.id]);
  });

  it('врач добавляет пропущенный шаг: проверка, повторный разбор его не стирает, метрика пропусков', async () => {
    const { res, login, call, doc } = await suggested();
    const add = (b: unknown) => call('POST', '/doctor/protocols/mydoc:701/care-steps', doc, b);
    expect((await add({ title: '', kind: 'lab' })).status).toBe(400);
    expect((await add({ title: 'МРТ', kind: 'ct' })).status).toBe(400);
    expect((await add({ title: 'ОАМ', kind: 'lab', serviceId: 1 })).status).toBe(400);
    const ok = await add({ title: 'Консультация терапевта', kind: 'specialist', serviceId: 9370, dueTo: '2030-01-20' });
    expect(ok.status).toBe(200);
    expect(ok.json.data).toMatchObject({ status: 'suggested', quote: 'Добавлено врачом', match: { serviceId: 9370 }, dueTo: '2030-01-20' });
    expect(JSON.stringify(ok.json.data)).not.toMatch(/manual|doctorId/);
    const again = await call('POST', '/doctor/protocols/mydoc:701/care-steps/suggest', doc);
    expect(again.json.data.map((s: any) => s.id)).toContain(ok.json.data.id);
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: ok.json.data.id, status: 'confirmed' }, { id: again.json.data.find((s: any) => s.quote !== 'Добавлено врачом').id, status: 'confirmed' }] });
    expect(res.json.data.length).toBe(2);
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/patient/care-steps', pat)).json.data.map((s: any) => s.title)).toContain('Консультация терапевта');
    const m = Object.fromEntries((await call('GET', '/clinic/metrics?branchId=2', doc)).json.data.map((x: any) => [x.key, x]));
    expect(m.added_manually.value).toBe(1);
    expect(m.steps_suggested.value).toBe(2);
  });

  it('права: пациент не предлагает шаги, чужой пациент и чужой шаг — 404', async () => {
    const { call, login, doc, res } = await suggested();
    const pat = await login('patient', OWNER);
    expect((await call('POST', '/doctor/protocols/mydoc:701/care-steps/suggest', pat)).status).toBe(403);
    expect((await call('POST', '/doctor/care-steps/confirm', pat, { steps: [{ id: res.json.data[0].id, status: 'confirmed' }] })).status).toBe(403);
    expect((await call('POST', '/doctor/protocols/mydoc:703/care-steps/suggest', doc)).status).toBe(404); // нет связи врач–пациент
    expect((await call('POST', '/doctor/protocols/mydoc:999/care-steps/suggest', doc)).status).toBe(404);
    expect((await call('POST', '/doctor/protocols/local:nope/care-steps/suggest', doc)).status).toBe(404);
    expect((await call('GET', '/doctor/care-gaps?branchId=77', doc)).status).toBe(404);
  });

  it('уведомления врачу: запись по шагу и просрочка без записи; без медсведений; условный шаг не напоминаем', async () => {
    const ctx = await suggested();
    const { res, call, login } = ctx;
    const [lab, consult] = res.json.data;
    await call('POST', '/doctor/care-steps/confirm', ctx.doc, { steps: [{ id: lab.id, status: 'confirmed' }, { id: consult.id, status: 'dismissed' }] });
    expect((await call('GET', '/doctor/notifications?branchId=2', ctx.doc)).json.data).toEqual([]);

    journal.push(jr(805, 3001, 500, DAY('2030-01-18'), 1, 9419));
    tick();
    let list = (await call('GET', '/doctor/notifications?branchId=2', ctx.doc)).json.data;
    expect(list.map((n: any) => [n.id, n.title])).toEqual([[`step-booked:${lab.id}`, 'Пациент записался по вашему шагу']]);
    expect(list[0].body).toMatch(/^Пациент Один · визит 18\.01 в \d\d:\d\d$/);
    // Структура для текста на языке интерфейса совпадает с русским текстом.
    expect(list[0].event).toMatchObject({ type: 'step_booked', patientName: 'Пациент Один', date: '18.01' });
    expect(list[0].event.time).toMatch(/^\d\d:\d\d$/);
    expect(JSON.stringify(list)).not.toContain(lab.title);

    // Запись отменили, срок прошёл — одно уведомление об отмене (не два: отмена + просрочка), срок — в тексте.
    journal[journal.length - 1] = jr(805, 3001, 500, DAY('2030-01-18'), 1, 9419, 0);
    nowMs = (DAY('2030-01-25') + 12 * 3600) * 1000;
    const doc = await login('doctor', DOCTOR);
    list = (await call('GET', '/doctor/notifications?branchId=2', doc)).json.data;
    expect(list.map((n: any) => [n.id, n.title])).toEqual([[`step-lost:${lab.id}:805`, 'Запись по вашему шагу отменена']]);
    expect(list[0].body).toBe('Пациент Один · запись на 18.01. Новой записи нет, срок прошёл.');
    expect(list[0].event).toEqual({ type: 'step_cancelled', patientName: 'Пациент Один', date: '18.01', late: true });
    // Повторный запрос не плодит дубли: тот же id.
    expect((await call('GET', '/doctor/notifications?branchId=2', doc)).json.data.map((n: any) => n.id)).toEqual([`step-lost:${lab.id}:805`]);
    // Без отмены, просто прошедший срок — прежнее уведомление о просрочке.
    journal.pop();
    tick();
    expect((await call('GET', '/doctor/notifications?branchId=2', doc)).json.data.map((n: any) => n.title)).toEqual(['Шаг пациента просрочен без записи']);
    expect(JSON.stringify(list)).not.toContain(lab.title);

    expect((await call('GET', '/doctor/notifications?branchId=77', doc)).status).toBe(404);
    expect((await call('GET', '/doctor/notifications?branchId=2', await login('patient', OWNER))).status).toBe(403);
  });

  it('уведомления врачу: условный шаг после срока не считается просроченным', async () => {
    seeings[0] = seeing(701, 3001, 'При сохранении болей — консультация невролога.');
    const ctx = await suggested();
    const [cond] = ctx.res.json.data;
    expect(cond.condition).toBe('При сохранении болей');
    await ctx.call('POST', '/doctor/care-steps/confirm', ctx.doc, { steps: [{ id: cond.id, status: 'confirmed' }] });
    nowMs = (DAY('2031-01-25') + 12 * 3600) * 1000;
    const doc = await ctx.login('doctor', DOCTOR);
    expect((await ctx.call('GET', '/doctor/notifications?branchId=2', doc)).json.data).toEqual([]);
  });

  it('пропущенные шаги и метрики с формулами', async () => {
    const ctx = await suggested();
    const { res, call, login } = ctx;
    let doc = ctx.doc;
    const [lab, consult] = res.json.data;
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed' }, { id: consult.id, status: 'dismissed' }] });
    expect((await call('GET', '/doctor/care-gaps?branchId=2', doc)).json.data).toEqual([]);

    nowMs = (DAY('2030-01-25') + 12 * 3600) * 1000;
    doc = await login('doctor', DOCTOR);
    const gaps = (await call('GET', '/doctor/care-gaps?branchId=2', doc)).json.data;
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ patientName: 'Пациент Один', daysOverdue: 3, step: { id: lab.id, status: 'overdue' } });

    let paymentCalls = 0;
    const res0 = await call('GET', '/clinic/metrics?branchId=2', doc);
    const m = Object.fromEntries(res0.json.data.map((x: any) => [x.key, x]));
    expect(m.steps_suggested.value).toBe(2);
    expect(m.steps_confirmed.value).toBe(1);
    expect(m.accepted_as_is).toMatchObject({ value: 50, basis: 'measured' });
    expect(m.dismissed.value).toBe(50);
    expect(m.overdue.value).toBe(1);
    expect(m.open_routes.value).toBe(1);
    expect(m.admin_hours.basis).toBe('estimate');
    expect(Object.values(m).every((x: any) => x.formula.length > 10)).toBe(true);
    // Финансы врачу не отдаются ни в каком виде (решение пользователя 13.12).
    expect(res0.json.data.some((x: any) => x.unit === '₸' || /revenue|paid|value_booked|выручк|оплат/i.test(x.key + x.label + x.formula))).toBe(false);

    // Визит состоялся — выполнение растёт, маршрут закрыт.
    journal.push({ ...jr(809, 3001, 500, DAY('2030-01-24'), 2, 9419), dateadd: DAY('2030-01-23') });
    payments = [{ id: 1, client_id: 3001, record_id: 809, money: 2500 }];
    tick();
    const m2 = Object.fromEntries((await call('GET', '/clinic/metrics?branchId=2', doc)).json.data.map((x: any) => [x.key, x]));
    expect(m2.booked_or_done.value).toBe(100);
    expect(m2.done.value).toBe(1);
    expect(m2.open_routes.value).toBe(0);
    expect(m2.done_last30.value).toBe(1);
    paymentCalls = requests.filter((p) => p === 'journalpayments').length;
    expect(paymentCalls).toBe(0); // платежи даже не запрашиваются
    payments = [];
  });

  it('условный шаг не просрочивается и не попадает в потерянные; снять условие можно только явно', async () => {
    seeings[0] = seeing(701, 3001, 'При повышении давления — ОАК через 2 недели.');
    const { res, login, call, doc } = await suggested();
    const [lab] = res.json.data;
    expect(lab).toMatchObject({ condition: 'При повышении давления', dueTo: '2030-01-22' });
    // Подтверждение врачом не означает, что условие выполнено: шаг остаётся условным.
    const ok = await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed' }] });
    expect(ok.json.data[0].condition).toBe('При повышении давления');
    nowMs = (DAY('2030-01-25') + 12 * 3600) * 1000;
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/patient/care-steps', pat)).json.data[0]).toMatchObject({ status: 'confirmed', condition: 'При повышении давления' });
    const doc2 = await login('doctor', DOCTOR);
    expect((await call('GET', '/doctor/care-gaps?branchId=2', doc2)).json.data).toEqual([]);
    let m = Object.fromEntries((await call('GET', '/clinic/metrics?branchId=2', doc2)).json.data.map((x: any) => [x.key, x.value]));
    expect([m.overdue, m.conditional, m.open_routes]).toEqual([0, 1, 0]);
    // Пустое условие — ошибка; null — врач явно сделал шаг обязательным, теперь срок работает.
    expect((await call('POST', '/doctor/care-steps/confirm', doc2, { steps: [{ id: lab.id, status: 'confirmed', condition: '  ' }] })).status).toBe(400);
    // Новое условие придумать нельзя — иначе просроченный шаг можно спрятать из потерянных.
    expect((await call('POST', '/doctor/care-steps/confirm', doc2, { steps: [{ id: lab.id, status: 'confirmed', condition: 'Если захочет' }] })).status).toBe(400);
    const made = await call('POST', '/doctor/care-steps/confirm', doc2, { steps: [{ id: lab.id, status: 'confirmed', condition: null }] });
    expect(made.json.data[0].condition).toBeUndefined();
    tick();
    expect((await call('GET', '/patient/care-steps', pat)).json.data[0].status).toBe('overdue');
    expect((await call('GET', '/doctor/care-gaps?branchId=2', doc2)).json.data).toHaveLength(1);
    m = Object.fromEntries((await call('GET', '/clinic/metrics?branchId=2', doc2)).json.data.map((x: any) => [x.key, x.value]));
    expect([m.overdue, m.conditional]).toEqual([1, 0]);
  });

  it('медицинское условие: пациент только сообщает, решает врач; история решений сохраняется', async () => {
    seeings[0] = seeing(701, 3001, 'При повышении давления — ОАК через 2 недели.');
    const { res, login, call, doc } = await suggested();
    const [lab] = res.json.data;
    expect(lab.conditionKind).toBe('clinical');
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed' }] });
    const pat = await login('patient', OWNER);
    const other = await login('patient', OTHER);
    // Чужой шаг — как несуществующий.
    expect((await call('POST', `/patient/care-steps/${lab.id}/condition-report`, other)).status).toBe(404);
    const rep = await call('POST', `/patient/care-steps/${lab.id}/condition-report`, pat);
    expect(rep.status).toBe(200);
    expect(rep.json.data).toMatchObject({ condition: 'При повышении давления', conditionKind: 'clinical', conditionReport: { status: 'pending' } });
    // Повтор не плодит сообщений.
    expect((await call('POST', `/patient/care-steps/${lab.id}/condition-report`, pat)).json.data.conditionReport.at).toBe(rep.json.data.conditionReport.at);
    // Сообщение пациента — не подтверждение: шаг остаётся условным и не просрочивается.
    expect((await call('GET', '/patient/care-steps', pat)).json.data[0]).toMatchObject({ status: 'confirmed', condition: 'При повышении давления' });
    const doc2 = await login('doctor', DOCTOR);
    const gaps = (await call('GET', '/doctor/care-gaps?branchId=2', doc2)).json.data;
    expect(gaps.map((g: any) => g.reason)).toEqual(['condition_reported']);
    const notes = (await call('GET', '/doctor/notifications?branchId=2', doc2)).json.data;
    expect(notes.some((n: any) => n.id.startsWith('step-condition:') && !/давлен/i.test(n.title + n.body))).toBe(true);
    // Врач: условие пока не наступило. Шаг остаётся условным, пациент видит решение и может сообщить снова.
    const declined = await call('POST', '/doctor/care-steps/confirm', doc2, { steps: [{ id: lab.id, status: 'confirmed', conditionReport: 'declined' }] });
    expect(declined.json.data[0].conditionReport.status).toBe('declined');
    expect((await call('GET', '/doctor/care-gaps?branchId=2', doc2)).json.data).toEqual([]);
    expect((await call('POST', '/doctor/care-steps/confirm', doc2, { steps: [{ id: lab.id, status: 'confirmed', conditionReport: 'declined' }] })).status).toBe(400);
    expect((await call('POST', `/patient/care-steps/${lab.id}/condition-report`, pat)).json.data.conditionReport.status).toBe('pending');
    // Врач: условие наступило — снимает его. Шаг обязательный, запись открыта.
    const cleared = await call('POST', '/doctor/care-steps/confirm', doc2, { steps: [{ id: lab.id, status: 'confirmed', condition: null }] });
    expect(cleared.json.data[0].condition).toBeUndefined();
    expect(cleared.json.data[0].conditionKind).toBeUndefined();
    expect(cleared.json.data[0].conditionReport).toBeUndefined();
    // Бытовым условие может назвать только врач; у шага без условия — ошибка.
    expect((await call('POST', '/doctor/care-steps/confirm', doc2, { steps: [{ id: lab.id, status: 'confirmed', conditionKind: 'everyday' }] })).status).toBe(400);
  });

  it('бытовое условие пациент решает сам: сообщать врачу не нужно', async () => {
    seeings[0] = seeing(701, 3001, 'Если будет удобно — ОАК через 2 недели.');
    const { res, login, call, doc } = await suggested();
    const [lab] = res.json.data;
    expect(lab).toMatchObject({ condition: 'Если будет удобно', conditionKind: 'everyday' });
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed' }] });
    const pat = await login('patient', OWNER);
    expect((await call('POST', `/patient/care-steps/${lab.id}/condition-report`, pat)).status).toBe(409);
    // Врач может решить иначе: условие медицинское — тогда сообщать нужно.
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed', conditionKind: 'clinical' }] });
    expect((await call('POST', `/patient/care-steps/${lab.id}/condition-report`, pat)).status).toBe(200);
  });

  it('память выбора: учится на явном выборе врача, объясняет подсказку, изолирует демо-сессии, забывает по просьбе', async () => {
    extraServices = [bsvc(9421, 'Общий анализ крови развёрнутый (5-diff)', 3000)];
    seeings.push(seeing(704, 3001, 'ОАК через месяц.'));
    const { res, call, login, doc } = await suggested();
    const lab = res.json.data.find((s: any) => s.kind === 'lab');
    expect(lab.match?.method).not.toBe('learned');
    // Подтверждение предложенного не записывается — только выбор другой услуги.
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed', serviceId: 9421 }] });
    const next = (await call('POST', '/doctor/protocols/mydoc:704/care-steps/suggest', doc)).json.data.find((s: any) => s.kind === 'lab');
    expect(next.match).toMatchObject({ serviceId: 9421, method: 'learned' });
    expect(next.match.reason).toMatch(/Вы выбирали эту услугу/);
    const mem = (await call('GET', '/doctor/memory?branchId=2', doc)).json.data;
    expect(mem).toHaveLength(1);
    expect(mem[0]).toMatchObject({ serviceId: 9421, count: 1, clinic: 'personal_only', quote: 'ОАК через 2 недели' });
    // Повторное подтверждение того же решения счётчик не накручивает.
    await call('POST', '/doctor/care-steps/confirm', doc, { steps: [{ id: lab.id, status: 'confirmed', serviceId: 9421 }] });
    expect((await call('GET', '/doctor/memory?branchId=2', doc)).json.data[0].count).toBe(1);
    // Другой эксперт на том же демо-аккаунте этой памяти не видит.
    const other = await login('doctor', DOCTOR);
    const fresh = (await call('POST', '/doctor/protocols/mydoc:704/care-steps/suggest', other)).json.data.find((s: any) => s.kind === 'lab');
    expect(fresh.match?.method).not.toBe('learned');
    expect((await call('GET', '/doctor/memory?branchId=2', other)).json.data).toEqual([]);
    // Забыть: подсказка исчезает. Чужой филиал — 404, пациенту — 403.
    expect((await call('POST', '/doctor/memory/forget', doc, { branchId: 77, key: mem[0].key })).status).toBe(404);
    expect((await call('POST', '/doctor/memory/forget', doc, { branchId: 2, key: mem[0].key })).json.data).toEqual({ forgotten: true });
    const after = (await call('POST', '/doctor/protocols/mydoc:704/care-steps/suggest', doc)).json.data.find((s: any) => s.kind === 'lab');
    expect(after.match?.method).not.toBe('learned');
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/doctor/memory?branchId=2', pat)).status).toBe(403);
  });

  it('поиск услуги без модели работает по словам и говорит почему; шаг чужого филиала — 404', async () => {
    const { res, call, doc, login } = await suggested();
    const r = await call('GET', '/doctor/services/search?branchId=2&q=' + encodeURIComponent('анализ крови') + '&stepId=' + encodeURIComponent(res.json.data[0].id), doc);
    expect(r.status).toBe(200);
    expect(r.json.data.mode).toBe('lexical');
    // Шаг настоящего протокола: модель выключена по решению 15.12, даже если бы была подключена.
    expect(r.json.data.fallbackReason).toBe(SemanticSearch.REAL_PROTOCOL_OFF);
    expect(r.json.data.items[0].serviceId).toBe(9419);
    // Шаг синтетического случая без подключённой модели: причина — «модель не подключена».
    const ctx = makeApp();
    const d = await ctx.demoCase('ОАК через 2 недели.');
    const ds = (await ctx.call('POST', `/doctor/protocols/${d.id}/care-steps/suggest`, d.doc)).json.data[0];
    const rd = await ctx.call('GET', '/doctor/services/search?branchId=2&q=' + encodeURIComponent('анализ крови') + '&stepId=' + encodeURIComponent(ds.id), d.doc);
    expect(rd.json.data.mode).toBe('lexical');
    expect(rd.json.data.fallbackReason).toMatch(/модель не подключена/);
    expect((await call('GET', '/doctor/services/search?branchId=2&q=', doc)).status).toBe(400);
    expect((await call('GET', '/doctor/services/search?branchId=2&q=x&stepId=step:nope', doc)).status).toBe(404);
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/doctor/services/search?branchId=2&q=x', pat)).status).toBe(403);
  });

  it('поиск услуги со stepId настоящего шага не вызывает модель; синтетический шаг и свободный запрос — вызывают', async () => {
    let calls = 0;
    const fake: EmbeddingProvider = { model: 'fake', embed: async (texts) => (calls++, texts.map(() => [1, 0, 0])) };
    const ctx = makeApp(fake);
    const doc = await ctx.login('doctor', DOCTOR);
    const real = (await ctx.call('POST', '/doctor/protocols/mydoc:701/care-steps/suggest', doc)).json.data[0];
    const q = '&q=' + encodeURIComponent('анализ крови');
    const r = await ctx.call('GET', '/doctor/services/search?branchId=2' + q + '&stepId=' + encodeURIComponent(real.id), doc);
    expect(r.json.data.mode).toBe('lexical');
    expect(r.json.data.fallbackReason).toBe(SemanticSearch.REAL_PROTOCOL_OFF);
    expect(calls).toBe(0);
    const d = await ctx.demoCase('ОАК через 2 недели.');
    const ds = (await ctx.call('POST', `/doctor/protocols/${d.id}/care-steps/suggest`, d.doc)).json.data[0];
    const before = calls; // разбор синтетического случая сам сверяет шаги моделью (Semantic Agent)
    const sem = await ctx.call('GET', '/doctor/services/search?branchId=2' + q + '&stepId=' + encodeURIComponent(ds.id), d.doc);
    expect(sem.json.data.mode).toBe('semantic');
    expect(calls).toBeGreaterThan(before);
  });

  it('свободный поиск: «УЗИ сердца» без эхокардиографии в прайсе — явное «нет услуги», УЗИ почек помечено несовместимым', async () => {
    extraServices.push(bsvc(9501, 'УЗИ почек', 7000), bsvc(9502, 'УЗИ органов брюшной полости', 9000));
    const { call, doc } = await suggested();
    const r = (await call('GET', '/doctor/services/search?branchId=2&q=' + encodeURIComponent('УЗИ сердца'), doc)).json.data;
    expect(r.missing).toBe('Эхокардиография');
    const kidney = r.items.find((x: any) => x.serviceId === 9501);
    expect(kidney?.incompatible).toBeTruthy();
    // Несовместимые — в конце списка, после всех совместимых.
    const firstBad = r.items.findIndex((x: any) => x.incompatible);
    expect(r.items.slice(firstBad).every((x: any) => x.incompatible)).toBe(true);
    // Когда услуга есть — она первая, «нет услуги» не пишем.
    extraServices.push(bsvc(9503, 'Эхокардиография (ЭхоКГ)', 15000));
    const fresh = await suggested(); // новый шлюз — без кэша прайса
    const ok = (await fresh.call('GET', '/doctor/services/search?branchId=2&q=' + encodeURIComponent('УЗИ сердца'), fresh.doc)).json.data;
    expect(ok.missing).toBeUndefined();
    expect(ok.items[0].serviceId).toBe(9503);
    expect(ok.items[0].incompatible).toBeUndefined();
  });

  it('смысловая подсказка: только когда правила ничего не нашли, с объяснением; подтверждает врач', async () => {
    extraServices = [bsvc(9431, 'Денситометрия (рентгеновская остеоденситометрия)', 15000), bsvc(9432, 'Кальций ионизированный', 2000)];
    seeings[0] = seeing(701, 3001, 'Сдать кровь на кальций через неделю. ОАК через 2 недели. Рентгеновский снимок лёгких.');
    // Фальшивая модель: «кость» и «денситометрия» — одно направление, всё остальное — другое. Во внешний сервис ничего не уходит.
    let calls = 0;
    const fake: EmbeddingProvider = { model: 'fake', embed: async (texts) => (calls++, texts.map((x) => (/кальц/iu.test(x) ? [1, 0, 0] : /рентген/iu.test(x) ? [0, 1, 0] : [0, 0, 1]))) };
    const ctx = makeApp(fake);
    // Настоящий протокол: модель не вызывается ни разу, подсказки BGE-M3 нет.
    const realDoc = await ctx.login('doctor', DOCTOR);
    const realSteps = (await ctx.call('POST', '/doctor/protocols/mydoc:701/care-steps/suggest', realDoc)).json.data;
    expect(calls).toBe(0);
    expect(realSteps.find((s: any) => /кальций/u.test(s.quote)).match?.method).not.toBe('ai');
    // Синтетический случай с тем же текстом: прежнее поведение.
    const { doc, id } = await ctx.demoCase('Сдать кровь на кальций через неделю. ОАК через 2 недели. Рентгеновский снимок лёгких.');
    const steps = (await ctx.call('POST', `/doctor/protocols/${id}/care-steps/suggest`, doc)).json.data;
    const ca = steps.find((s: any) => /кальций/u.test(s.quote));
    const xray = steps.find((s: any) => /снимок/u.test(s.quote));
    const lab = steps.find((s: any) => s.kind === 'lab');
    expect(ca.match).toMatchObject({ serviceId: 9432, method: 'ai' });
    expect(ca.match.reason).toMatch(/похожая не значит та же/);
    expect(ca.status).toBe('suggested');
    // Рентгенографии в прайсе нет: «рентгеновская денситометрия» близка по смыслу, но модель её не предлагает — только вариант для врача.
    expect(xray.match).toBeNull();
    expect(xray.alternatives?.map((a: any) => a.serviceId)).toContain(9431);
    // Правила нашли услугу сами — модель её не трогает.
    expect(lab.match).toMatchObject({ serviceId: 9419, method: expect.not.stringMatching(/ai|learned/) });
    expect(calls).toBeGreaterThan(0);
  });
});
