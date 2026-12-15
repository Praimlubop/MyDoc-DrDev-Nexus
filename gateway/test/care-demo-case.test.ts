import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';
import type { EmbeddingProvider } from '../src/care/semantic.ts';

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
  return async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    requests.push(`${init?.method ?? 'GET'} ${path}`);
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

function makeApp(env: Record<string, string> = {}) {
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, TENANTS, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fakeFetch(), now: () => nowMs }));
  const app = createApp(
    { SESSION_SECRET: SECRET, DEMO_MODE: '1', DEMO_PASSWORD: 'demo-pass', DEMO_PHONES: [OWNER, OTHER, DOCTOR].join(','), DEMO_PATIENT_PHONE: OWNER, DEMO_DOCTOR_PHONE: DOCTOR, ...env },
    { registry, store: new Store(), now: () => nowMs },
  );
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(`/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  const demo = async (role: 'patient' | 'doctor', demoCase?: string) => (await call('POST', '/auth/demo', undefined, demoCase ? { role, demoCase } : { role })).json.data.accessToken as string;
  return { call, demo };
}

beforeEach(() => {
  nowMs = (D0 + 12 * 3600) * 1000;
  extraServices = [bsvc(9368, 'УЗИ органов брюшной полости', 9000), bsvc(9369, 'УЗИ почек', 8000), bsvc(9420, 'ОАМ', 2000), bsvc(9488, 'Прием врача хирурга', 10000)];
  seeings = [];
  journal = [];
});

describe('демонстрационный приём Nexus', () => {
  it('полный цикл: случай → разбор с условиями и проверкой совместимости → подтверждение → маршрут пациента', async () => {
    const { call, demo } = makeApp();
    const doc = await demo('doctor');
    const created = await call('POST', '/doctor/demo-case', doc, { branchId: 2 });
    expect(created.status).toBe(200);
    const p = created.json.data;
    expect(p).toMatchObject({ final: true, demo: true, patientId: 3001, branchId: 2, source: 'local', syncedToMis: false });
    expect(p.id).toMatch(/^local:demo-/);

    const pat = await demo('patient');
    // До подтверждения врачом пациент шагов не видит.
    const sug = await call('POST', `/doctor/protocols/${encodeURIComponent(p.id)}/care-steps/suggest`, doc);
    expect(sug.status).toBe(200);
    const steps = sug.json.data as any[];
    const by = (re: RegExp) => steps.find((s) => re.test(s.quote));
    expect(by(/Повторный приём терапевта/)?.match?.serviceName).toBe('Консультация врача терапевта');
    expect(by(/общий анализ крови/)?.match?.serviceName).toBe('ОАК');
    expect(by(/хирурга/)?.condition).toMatch(/Если боли/);
    expect(by(/кардиолога/)?.condition).toMatch(/давления/);
    // Допплер в рекомендации, в прайсе только «УЗИ почек» без него: услугу сам не выбирает и объясняет почему.
    const kidney = by(/почек/);
    expect(kidney?.match).toBeNull();
    expect(kidney?.noMatchReason).toMatch(/кровотока/);
    // Терапия не становится шагом записи.
    expect(steps.some((s) => /терапи/i.test(s.quote) && !/терапевт/i.test(s.quote))).toBe(false);
    expect((await call('GET', '/patient/care-steps', pat)).json.data).toHaveLength(0);

    const decide = steps.filter((s) => s.match).map((s) => ({ id: s.id, status: 'confirmed' }));
    const conf = await call('POST', '/doctor/care-steps/confirm', doc, { steps: decide });
    expect(conf.status).toBe(200);
    const route = (await call('GET', '/patient/care-steps', pat)).json.data as any[];
    expect(route.length).toBe(decide.length);
    expect(route.every((s) => s.quote && s.match)).toBe(true);
    // Nexus Dependencies: «повторный приём … с результатами анализов» ждёт анализов — так написал врач.
    const revisit = route.find((s) => /Повторный приём/.test(s.quote));
    expect(revisit.after.because).toMatch(/с результатами анализов/);
    expect(revisit.after.titles.length).toBeGreaterThanOrEqual(2);
    expect(route.filter((s) => revisit.after.stepIds.includes(s.id)).every((s) => s.kind === 'lab')).toBe(true);
    // Пациенту не уходит служебное врача: варианты услуг, проверки, причины подбора и предупреждения.
    expect(route.some((s) => s.alternatives || s.explain || s.match.reason !== undefined || s.match.warning !== undefined)).toBe(false);
    // Nexus Explain: у каждой подобранной услуги врач видит пройденные проверки совместимости, без процентов.
    for (const s of steps.filter((x) => x.match)) {
      expect(s.explain.checks.length).toBe(4);
      expect(s.explain.checks.every((c: any) => c.ok)).toBe(true);
    }
    const protocols = (await call('GET', '/patient/protocols', pat)).json.data as any[];
    expect(protocols.some((x) => x.id === p.id && x.demo === true)).toBe(true);
  });

  it('у каждого эксперта свой случай; старые случаи удаляются вместе с шагами', async () => {
    const { call, demo } = makeApp();
    const a = await demo('doctor');
    const b = await demo('doctor');
    const first = (await call('POST', '/doctor/demo-case', a, { branchId: 2 })).json.data;
    nowMs += 1000;
    const second = (await call('POST', '/doctor/demo-case', b, { branchId: 2 })).json.data;
    expect(second.id).not.toBe(first.id);
    const s1 = (await call('POST', `/doctor/protocols/${encodeURIComponent(first.id)}/care-steps/suggest`, a)).json.data as any[];
    expect(s1.length).toBeGreaterThan(3);
    expect((await call('POST', `/doctor/protocols/${encodeURIComponent(second.id)}/care-steps/suggest`, b)).status).toBe(200);
    for (let i = 0; i < 11; i++) { nowMs += 1000; expect((await call('POST', '/doctor/demo-case', b, { branchId: 2 })).status).toBe(200); }
    // Первый случай вытеснен: протокол и его шаги удалены, второй ещё хранится.
    expect((await call('POST', `/doctor/protocols/${encodeURIComponent(first.id)}/care-steps/suggest`, a)).status).toBe(404);
    expect((await call('POST', '/doctor/care-steps/confirm', a, { steps: [{ id: s1[0].id, status: 'confirmed' }] })).status).toBe(404);
    expect((await call('GET', `/doctor/protocols/${encodeURIComponent(second.id)}/care-steps`, b)).status).toBe(200);
  });

  it('демо-пациент видит только случай, где врач последним подтвердил шаги', async () => {
    const { call, demo } = makeApp();
    const a = await demo('doctor');
    const b = await demo('doctor');
    const pat = await demo('patient');
    const caseA = (await call('POST', '/doctor/demo-case', a, { branchId: 2 })).json.data;
    const stepsA = (await call('POST', `/doctor/protocols/${encodeURIComponent(caseA.id)}/care-steps/suggest`, a)).json.data as any[];
    nowMs += 1000;
    await call('POST', '/doctor/care-steps/confirm', a, { steps: stepsA.filter((s) => s.match).map((s) => ({ id: s.id, status: 'confirmed' })) });
    nowMs += 1000;
    // Второй эксперт открыл свой случай, но ещё не подтвердил: первый видит свой результат.
    const caseB = (await call('POST', '/doctor/demo-case', b, { branchId: 2 })).json.data;
    const route = (await call('GET', '/patient/care-steps', pat)).json.data as any[];
    expect(route.every((s) => s.protocolId === caseA.id)).toBe(true);
    expect(route.length).toBeGreaterThan(0);
    const list = (await call('GET', '/patient/protocols', pat)).json.data as any[];
    expect(list.filter((x) => x.demo).map((x) => x.id)).toEqual([caseA.id]);
    nowMs += 1000;
    const stepsB = (await call('POST', `/doctor/protocols/${encodeURIComponent(caseB.id)}/care-steps/suggest`, b)).json.data as any[];
    await call('POST', '/doctor/care-steps/confirm', b, { steps: [{ id: stepsB.find((s) => s.match).id, status: 'confirmed' }] });
    const after = (await call('GET', '/patient/care-steps', pat)).json.data as any[];
    expect(after.map((s) => s.protocolId)).toEqual([caseB.id]);
  });

  it('два эксперта одновременно: у каждого своя сессия пациента и свой случай; в MyDoc ничего не пишется', async () => {
    const { call, demo } = makeApp();
    requests.length = 0;
    const a = await demo('doctor');
    const b = await demo('doctor');
    const caseA = (await call('POST', '/doctor/demo-case', a, { branchId: 2 })).json.data;
    const caseB = (await call('POST', '/doctor/demo-case', b, { branchId: 2 })).json.data;
    expect(caseA.id).not.toBe(caseB.id);
    const sA = (await call('POST', `/doctor/protocols/${encodeURIComponent(caseA.id)}/care-steps/suggest`, a)).json.data as any[];
    const sB = (await call('POST', `/doctor/protocols/${encodeURIComponent(caseB.id)}/care-steps/suggest`, b)).json.data as any[];
    nowMs += 1000;
    await call('POST', '/doctor/care-steps/confirm', a, { steps: sA.filter((s) => s.match).map((s) => ({ id: s.id, status: 'confirmed' })) });
    nowMs += 1000;
    // Второй подтвердил позже: без привязки к сессии первый эксперт увидел бы чужой случай.
    await call('POST', '/doctor/care-steps/confirm', b, { steps: [{ id: sB.find((s) => s.match).id, status: 'confirmed' }] });
    const patA = await demo('patient', caseA.id);
    const patB = await demo('patient', caseB.id);
    const routeA = (await call('GET', '/patient/care-steps', patA)).json.data as any[];
    const routeB = (await call('GET', '/patient/care-steps', patB)).json.data as any[];
    expect(routeA.length).toBeGreaterThan(1);
    expect(routeA.every((s) => s.protocolId === caseA.id)).toBe(true);
    expect(routeB.map((s) => s.protocolId)).toEqual([caseB.id]);
    expect(((await call('GET', '/patient/protocols', patA)).json.data as any[]).filter((x) => x.demo).map((x) => x.id)).toEqual([caseA.id]);
    expect(((await call('GET', '/patient/protocols', patB)).json.data as any[]).filter((x) => x.demo).map((x) => x.id)).toEqual([caseB.id]);
    // Выдуманный id и не-демо id не дают ничего нового: работает обычный выбор.
    for (const bad of ['local:demo-00000000-0000-0000-0000-000000000000', 'mydoc:1', 'local:demo-x']) {
      const p = await demo('patient', bad);
      expect(((await call('GET', '/patient/care-steps', p)).json.data as any[]).map((s) => s.protocolId)).toEqual([caseB.id]);
    }
    // Шлюз только читал MyDoc: ни одного POST, PUT или DELETE.
    expect(requests.filter((r) => !r.startsWith('GET ')).length).toBe(0);
    expect(requests.length).toBeGreaterThan(0);
  });

  it('эксперт пишет свой текст: разбор настоящий, управляющие символы убраны, длина ограничена', async () => {
    const { call, demo } = makeApp();
    const a = await demo('doctor');
    const own = (await call('POST', '/doctor/demo-case', a, { branchId: 2, recommendations: '\u0007При сохранении слабости сдать ОАК. Консультация кардиолога через месяц.' })).json.data;
    expect(JSON.stringify(own.sections)).not.toContain('\u0007');
    const steps = (await call('POST', `/doctor/protocols/${encodeURIComponent(own.id)}/care-steps/suggest`, a)).json.data as any[];
    expect(steps.map((x) => x.match?.serviceName)).toEqual(['ОАК', 'Консультация кардиолога']);
    expect(steps[0].condition).toContain('При сохранении слабости');
    const long = (await call('POST', '/doctor/demo-case', a, { branchId: 2, recommendations: 'Сдать ОАК. '.repeat(400) })).json.data;
    expect([...long.sections[1].fields[0].value].length).toBe(2000);
    const empty = (await call('POST', '/doctor/demo-case', a, { branchId: 2, recommendations: '  ' })).json.data;
    expect(empty.sections[1].fields[0].value).toContain('Повторный приём терапевта');
  });

  it('ручной выбор несовместимой услуги: без явного подтверждения 409, с подтверждением — предупреждение остаётся в шаге', async () => {
    const { call, demo } = makeApp();
    const a = await demo('doctor');
    const cs = (await call('POST', '/doctor/demo-case', a, { branchId: 2 })).json.data;
    const steps = (await call('POST', `/doctor/protocols/${encodeURIComponent(cs.id)}/care-steps/suggest`, a)).json.data as any[];
    const kidney = steps.find((x) => /допплер/i.test(x.quote));
    expect(kidney.match).toBeNull();
    // Несовместимый вариант помечен заранее, а не только ошибкой при отправке.
    const alt = (kidney.alternatives ?? []).find((x: any) => x.serviceName === 'УЗИ почек');
    expect(alt).toBeDefined();
    expect(alt.incompatible).toContain('кровоток');
    const silent = await call('POST', '/doctor/care-steps/confirm', a, { steps: [{ id: kidney.id, status: 'confirmed', serviceId: 9369 }] });
    expect(silent.status).toBe(409);
    expect(silent.json.error.message).toContain('кровоток');
    // Ничего не сохранилось: шаг по-прежнему ждёт решения.
    const still = (await call('GET', `/doctor/protocols/${encodeURIComponent(cs.id)}/care-steps`, a)).json.data.find((x: any) => x.id === kidney.id);
    expect(still.status).toBe('suggested');
    const ack = await call('POST', '/doctor/care-steps/confirm', a, { steps: [{ id: kidney.id, status: 'confirmed', serviceId: 9369, acknowledgeIncompatible: true }] });
    expect(ack.status).toBe(200);
    const saved = ack.json.data.find((x: any) => x.id === kidney.id);
    expect(saved.match.serviceName).toBe('УЗИ почек');
    expect(saved.match.warning).toContain('кровоток');
    expect(saved.match.method).toBe('exact'); // решение врача, а не подсказка Nexus
    // Объяснение не прячет несовместимость: проверка параметров не пройдена и объяснена.
    const failed = saved.explain.checks.filter((c: any) => !c.ok);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.map((c: any) => c.note ?? '').join(' ')).toContain('кровоток');
    // В память не попало: в новом случае Nexus снова не подставляет УЗИ почек.
    const next = (await call('POST', '/doctor/demo-case', a, { branchId: 2 })).json.data;
    const again = (await call('POST', `/doctor/protocols/${encodeURIComponent(next.id)}/care-steps/suggest`, a)).json.data.find((x: any) => /допплер/i.test(x.quote));
    expect(again.match).toBeNull();
    // Совместимая замена подтверждения не требует.
    const ok = steps.find((x) => /общий анализ крови/i.test(x.quote));
    expect((await call('POST', '/doctor/care-steps/confirm', a, { steps: [{ id: ok.id, status: 'confirmed', serviceId: 9419 }] })).status).toBe(200);
  });

  it('текст с персональными данными не принимается и не уходит в модель', async () => {
    const { call, demo } = makeApp();
    const a = await demo('doctor');
    for (const bad of ['Позвонить по номеру +7 700 000 00 22, сдать ОАК.', 'ИИН 000000000000, ОАК.', 'Пациент Иванов Сергей, ОАК через неделю.', 'Результаты на test@example.com', 'Дата рождения 01.02.1985, ОАК.']) {
      const r = await call('POST', '/doctor/demo-case', a, { branchId: 2, recommendations: bad });
      expect(r.status, bad).toBe(400);
    }
    const fine = await call('POST', '/doctor/demo-case', a, { branchId: 2, recommendations: 'Сдать ОАК до 20.12. Консультация кардиолога через 2 недели, давление выше 140/90.' });
    expect(fine.status).toBe(200);
  });

  it("быстрый вход выключен: «Посмотреть как пациент» закрыт даже для настоящего случая", async () => {
    const { call } = makeApp({ DEMO_QUICK_LOGIN: "0" });
    const doc = (await call("POST", "/auth/login", undefined, { role: "doctor", phone: DOCTOR, password: "demo-pass" })).json.data.accessToken as string;
    const created = await call("POST", "/doctor/demo-case", doc, { branchId: 2 });
    expect(created.status).toBe(200);
    const id = created.json.data.id as string;
    expect((await call("POST", "/auth/demo", undefined, { role: "patient", demoCase: id })).status).toBe(404);
    expect((await call("POST", "/auth/demo", undefined, { role: "patient", demoCase: id.slice(0, -4) + "ffff" })).status).toBe(404);
    expect((await call("POST", "/auth/demo", undefined, { role: "patient" })).status).toBe(404);
  });

  it('только демо-вход врача на тестовом стенде и только в филиале с карточкой демо-пациента', async () => {
    const off = makeApp({ DEMO_PATIENT_PHONE: '' });
    expect((await off.call('POST', '/doctor/demo-case', await off.demo('doctor'), { branchId: 2 })).status).toBe(404);
    const { call, demo } = makeApp();
    expect((await call('POST', '/doctor/demo-case', await demo('patient'), { branchId: 2 })).status).toBe(403);
    expect((await call('POST', '/doctor/demo-case', undefined, { branchId: 2 })).status).toBe(401);
    expect((await call('POST', '/doctor/demo-case', await demo('doctor'), { branchId: 77 })).status).toBe(404);
  });
});
