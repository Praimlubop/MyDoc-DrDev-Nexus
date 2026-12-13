import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';
import { linkAppointment, linkAppointments, parseProtocolId } from '../src/routes/protocols.ts';

// Синтетические данные: телефоны, имена и тексты протоколов выдуманы.
const SECRET = 'y'.repeat(32);
const OWNER = '77000000011';
const OTHER = '77000000012';
const DOCTOR = '77000000013';
const DAY_TS = Date.UTC(2030, 0, 5) / 1000 - 5 * 3600; // 05.01.2030 00:00 по Алматы

/** PHP serialize() для строк и массивов; длины строк — в байтах UTF-8, как у MyDoc. */
function ser(v: unknown): string {
  if (typeof v === 'string') return `s:${Buffer.byteLength(v, 'utf8')}:"${v}";`;
  if (typeof v === 'number') return `i:${v};`;
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v as object);
  return `a:${entries.length}:{${entries.map(([k, x]) => (typeof k === 'number' ? `i:${k};` : ser(k)) + ser(x)).join('')}}`;
}
const field = (label: string, type: string, tmpl: string, value: string) => [label, type, tmpl, '0', '0', value];

const seeing = (id: number, patientId: number, status: number, createdAt: number, recommendation: string) => ({
  id,
  patient_id: patientId,
  user_id: 437,
  create_date: createdAt,
  status,
  token: 'secret-token-not-for-app',
  branch_id: 2,
  last_update_time: '',
  details: [
    { detail_id: id * 10 + 1, group_num: 1, group_name: 'Приём терапевта', data: ser([field('Жалобы', 'textarea', '', 'Синтетическая жалоба'), field('Давление', 'numbers', 'мм рт. ст.', '120')]) },
    { detail_id: id * 10 + 2, group_num: 2, group_name: 'Рекомендации', data: ser([field('Рекомендовано', 'textarea', '', recommendation), field('Явка', 'select2', 'Через неделю|Через месяц', 'Через месяц')]) },
  ],
});

let seeings: ReturnType<typeof seeing>[];
let journal: Array<Record<string, unknown>>;

function fakeFetch(): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    const q = url.searchParams;
    let data: unknown = [];
    if (path === 'patients') {
      const all = [
        { id: 3001, branch_id: 2, fio: 'Пациент Один', dob: '01.01.1980', sex: 1, phone: OWNER, iin: null, online_access: 1, last_update_time: '' },
        { id: 3002, branch_id: 2, fio: 'Пациент Два', dob: '01.01.1981', sex: 0, phone: OTHER, iin: null, online_access: 1, last_update_time: '' },
      ];
      data = all.filter((p) => (!q.get('phone') || p.phone === q.get('phone')) && (!q.get('id') || String(p.id) === q.get('id')));
    }
    if (path === 'patientseeing') {
      // Имитируем «непослушный» фильтр: API отдаёт всё, шлюз обязан перепроверить сам.
      data = seeings;
    }
    if (path === 'journal') {
      const dayIso = (ts: number) => new Date((ts + 5 * 3600) * 1000).toISOString().slice(0, 10);
      data = journal.filter(
        (r) =>
          (!q.get('patient_id') || String(r.patient_id) === q.get('patient_id')) &&
          (!q.get('id') || String(r.id) === q.get('id')) &&
          (!q.get('master_id') || String(r.master_id) === q.get('master_id')) &&
          (!q.get('branch_id') || String(r.branch_id) === q.get('branch_id')) &&
          (!q.get('day') || dayIso(r.day as number) === q.get('day')),
      );
    }
    if (path === 'users') data = [{ id: 437, fullname: 'Врач Синтетический', username: DOCTOR }];
    if (path === 'userpositions') data = [{ id: 1, user_id: 437, pos_id: '5', branch_id: 2 }, { id: 2, user_id: 437, pos_id: '9', branch_id: 2 }];
    if (path === 'positions') data = [{ id: 5, branch_id: 2, name: 'Терапевт' }, { id: 9, branch_id: 2, name: 'Администратор' }];
    if (path === 'worktime') data = q.get('doc_id') === '437' ? [{ branch_id: 2 }] : [];
    if (path === 'branches') data = [{ id: 2, name: 'Филиал', short_name: 'Ф', director: '', bin: '' }];
    if (path === 'services') data = [];
    return new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data }), { status: 200 });
  };
}

function makeApp() {
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, TENANTS, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fakeFetch() }));
  const app = createApp(
    { SESSION_SECRET: SECRET, DEMO_MODE: '1', DEMO_PASSWORD: 'demo-pass', DEMO_PHONES: [OWNER, OTHER, DOCTOR].join(',') },
    { registry, store: new Store() },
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
  return { call, login };
}

beforeEach(() => {
  const at10 = DAY_TS + 10 * 3600 + 20 * 60; // протокол создан в 10:20, приём был в 10:00
  seeings = [
    seeing(701, 3001, 1, at10, 'Повторный приём через месяц'),
    seeing(702, 3001, 0, at10 + 600, 'Черновик врача'), // черновик — пациенту не показываем
    seeing(703, 3002, 1, at10, 'Чужая рекомендация'),
    { ...seeing(704, 3002, 1, at10, 'Ещё одна'), details: [...seeing(704, 3002, 1, at10, 'Ещё одна').details, { detail_id: 7043, group_num: 3, group_name: 'План обследования', data: ser([field('Анализы', 'input', '', 'ОАК синтетический')]) }] },
  ];
  journal = [
    { id: 801, patient_id: 3001, master_id: 437, branch_id: 2, day: DAY_TS, timefrom: 36000, timeto: 37800, status: 2, rec_status: 1, dateadd: 0, comment: null, last_update_time: '', details: [] },
    { id: 802, patient_id: 3001, master_id: 437, branch_id: 2, day: DAY_TS, timefrom: 54000, timeto: 55800, status: 1, rec_status: 1, dateadd: 0, comment: null, last_update_time: '', details: [] },
    { id: 803, patient_id: 3002, master_id: 999, branch_id: 2, day: DAY_TS, timefrom: 39600, timeto: 41400, status: 1, rec_status: 1, dateadd: 0, comment: null, last_update_time: '', details: [] },
  ];
});

describe('протоколы пациента (C-05)', () => {
  it('только свои и только подписанные; запись привязана по врачу и дню', async () => {
    const { call, login } = makeApp();
    const token = await login('patient', OWNER);
    const r = await call('GET', '/patient/protocols', token);
    expect(r.status).toBe(200);
    expect(r.json.data.map((p: any) => p.id)).toEqual(['mydoc:701']);
    const p = r.json.data[0];
    expect(p.final).toBe(true);
    expect(p.appointmentId).toBe(801); // ближайшая по времени запись того же врача в тот же день
    expect(p.doctorName).toBe('Врач Синтетический');
    expect(p.sections[1].fields[0].value).toBe('Повторный приём через месяц');
    expect(JSON.stringify(r.json)).not.toContain('secret-token-not-for-app');
  });

  it('чужой протокол и черновик — 404, как несуществующие', async () => {
    const { call, login } = makeApp();
    const token = await login('patient', OWNER);
    expect((await call('GET', '/patient/protocols/mydoc:701', token)).status).toBe(200);
    expect((await call('GET', '/patient/protocols/mydoc:703', token)).status).toBe(404);
    expect((await call('GET', '/patient/protocols/702', token)).status).toBe(404);
    expect((await call('GET', '/patient/protocols/..%2F..%2Fjournal', token)).status).toBe(404);
    expect((await call('GET', '/patient/protocols')).status).toBe(401);
  });

  it('врачу маршруты пациента недоступны', async () => {
    const { call, login } = makeApp();
    const token = await login('doctor', DOCTOR);
    expect((await call('GET', '/patient/protocols', token)).status).toBe(403);
  });
});

describe('шаблоны для врача (C-05)', () => {
  it('структура из подписанных протоколов без значений пациентов, дубли схлопнуты', async () => {
    const { call, login } = makeApp();
    const token = await login('doctor', DOCTOR);
    const r = await call('GET', '/doctor/templates?branchId=2', token);
    expect(r.status).toBe(200);
    expect(r.json.data).toHaveLength(1); // 701, 703, 704 — один шаблон (704 с лишним разделом), 702 — черновик
    const t = r.json.data[0];
    expect(t.origin).toBe('mydoc_structure');
    expect(t.specialty).toBe('Терапевт');
    expect(t.sections.map((s: any) => s.title)).toEqual(['Приём терапевта', 'Рекомендации', 'План обследования']);
    expect(t.sections[2].fields.map((f: any) => [f.label, f.value])).toEqual([['Анализы', '']]);
    expect(t.sections[0].fields[1].unit).toBe('мм рт. ст.');
    expect(t.sections[1].fields[1].options).toEqual(['Через неделю', 'Через месяц']);
    const text = JSON.stringify(r.json);
    for (const leak of ['ОАК синтетический', 'Ещё одна', 'Синтетическая жалоба', 'Повторный приём', 'Чужая рекомендация', '120', 'secret-token']) expect(text).not.toContain(leak);
  });

  it('чужой филиал — 404; пациенту — 403', async () => {
    const { call, login } = makeApp();
    const doc = await login('doctor', DOCTOR);
    expect((await call('GET', '/doctor/templates?branchId=19', doc)).status).toBe(404);
    expect((await call('GET', '/doctor/templates', doc)).status).toBe(400);
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/doctor/templates?branchId=2', pat)).status).toBe(403);
  });
});

describe('вспомогательные функции', () => {
  it('номер протокола: только цифры', () => {
    expect(parseProtocolId('mydoc:154076')).toBe(154076);
    expect(parseProtocolId('42')).toBe(42);
    expect(() => parseProtocolId('local:abc')).toThrow();
    expect(() => parseProtocolId('1 OR 1=1')).toThrow();
  });
  it('протокол привязывается к приёму, который уже начался, а не к следующему', () => {
    const s = { id: 1, patient_id: 3001, user_id: 437, create_date: DAY_TS + 12 * 3600 + 40 * 60, status: 1, branch_id: 2, last_update_time: '' };
    // записи 801 (10:00) и 802 (15:00); протокол в 12:40 — к 801, хотя до 802 ближе по модулю не намного
    expect(linkAppointment(s, journal as any)).toBe(801);
    // протокол заведён до первой записи дня — ближайшая следующая
    expect(linkAppointment({ ...s, create_date: DAY_TS + 9 * 3600 }, journal as any)).toBe(801);
  });
  it('другой филиал и «не пришёл» не привязываются', () => {
    const s = { id: 1, patient_id: 3001, user_id: 437, create_date: DAY_TS + 16 * 3600, status: 1, branch_id: 3, last_update_time: '' };
    expect(linkAppointment(s, journal as any)).toBeNull();
    const noShow = journal.map((r) => ({ ...r, status: 3 }));
    expect(linkAppointment({ ...s, branch_id: 2 }, noShow as any)).toBeNull();
  });
  it('без записи того же врача в тот же день привязки нет', () => {
    const s = { id: 1, patient_id: 3001, user_id: 999, create_date: DAY_TS + 3600, status: 1, branch_id: 2, last_update_time: '' };
    expect(linkAppointment(s, journal as any)).toBeNull();
  });
});

describe('привязка нескольких протоколов в один день', () => {
  const sAt = (id: number, hh: number, mm: number) => ({ id, patient_id: 3001, user_id: 437, create_date: DAY_TS + hh * 3600 + mm * 60, status: 1, branch_id: 2, last_update_time: '' });
  it('два протокола и два приёма — каждому свой', () => {
    const m = linkAppointments([sAt(2, 15, 20), sAt(1, 10, 30)], journal as any);
    expect(m.get(1)).toBe(801);
    expect(m.get(2)).toBe(802);
  });
  it('второй протокол того же утреннего визита не уходит к приёму в 15:00', () => {
    const m = linkAppointments([sAt(1, 10, 20), sAt(2, 10, 40)], journal as any);
    expect(m.get(1)).toBe(801);
    expect(m.get(2)).toBeNull();
  });
  it('протокол, открытый за 10 минут до приёма, относится к нему', () => {
    const m = linkAppointments([sAt(1, 10, 20), sAt(2, 14, 50)], journal as any);
    expect([m.get(1), m.get(2)]).toEqual([801, 802]);
  });
});

describe('кабинет врача (C-09)', () => {
  it('филиалы и расписание дня с именами пациентов', async () => {
    const { call, login } = makeApp();
    const doc = await login('doctor', DOCTOR);
    const b = await call('GET', '/doctor/branches', doc);
    expect(b.json.data.map((x: any) => x.branchId)).toEqual([2]);
    const r = await call('GET', '/doctor/schedule?branchId=2&date=2030-01-05', doc);
    expect(r.status).toBe(200);
    expect(r.json.data.map((a: any) => [a.id, a.timeFrom, a.patientName, a.visitState])).toEqual([
      [801, '10:00', 'Пациент Один', 'not_started'],
      [802, '15:00', 'Пациент Один', 'not_started'],
    ]);
    expect((await call('GET', '/doctor/schedule?branchId=19&date=2030-01-05', doc)).status).toBe(404);
    expect((await call('GET', '/doctor/schedule?branchId=2&date=05.01.2030', doc)).status).toBe(400);
  });

  it('дни с приёмами: отменённые и чужие не считаются', async () => {
    const { call, login } = makeApp();
    const doc = await login('doctor', DOCTOR);
    journal.push({ ...journal[0], id: 804, day: DAY_TS + 86400, rec_status: 0 });
    const r = await call('GET', '/doctor/schedule/days?branchId=2&from=2030-01-01', doc);
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual([{ date: '2030-01-05', count: 2 }]);
    expect((await call('GET', '/doctor/schedule/days?branchId=2&from=bad', doc)).status).toBe(400);
  });

  it('карточка — только при связи врач–пациент, данные маскированы', async () => {
    const { call, login } = makeApp();
    const doc = await login('doctor', DOCTOR);
    const p = await call('GET', '/doctor/patients/3001?branchId=2', doc);
    expect(p.status).toBe(200);
    expect(p.json.data.fullName).toBe('Пациент Один');
    expect(p.json.data.phoneMasked).not.toContain('000000');
    expect((await call('GET', '/doctor/patients/3002?branchId=2', doc)).status).toBe(404);
    expect((await call('GET', '/doctor/patients/3002/history?branchId=2', doc)).status).toBe(404);
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/doctor/patients/3001?branchId=2', pat)).status).toBe(403);
  });

  it('история: записи и подписанные протоколы, черновик MyDoc не виден', async () => {
    const { call, login } = makeApp();
    const doc = await login('doctor', DOCTOR);
    const h = await call('GET', '/doctor/patients/3001/history?branchId=2', doc);
    expect(h.status).toBe(200);
    expect(h.json.data.appointments.map((a: any) => a.id).sort()).toEqual([801, 802]);
    expect(h.json.data.protocols.map((p: any) => p.id)).toEqual(['mydoc:701']);
    expect(h.json.data.appointments.find((a: any) => a.id === 801).hasProtocol).toBe(true);
  });

  it('статус приёма: по порядку, только своя запись', async () => {
    const { call, login } = makeApp();
    const doc = await login('doctor', DOCTOR);
    expect((await call('POST', '/doctor/appointments/801/state', doc, { state: 'completed' })).status).toBe(409);
    const st = await call('POST', '/doctor/appointments/801/state', doc, { state: 'in_progress' });
    expect(st.status).toBe(200);
    expect(st.json.data.visitState).toBe('in_progress');
    expect((await call('POST', '/doctor/appointments/801/state', doc, { state: 'completed' })).json.data.visitState).toBe('completed');
    expect((await call('POST', '/doctor/appointments/801/state', doc, { state: 'toString' })).status).toBe(400);
    expect((await call('POST', '/doctor/appointments/803/state', doc, { state: 'in_progress' })).status).toBe(404);
    const day = await call('GET', '/doctor/schedule?branchId=2&date=2030-01-05', doc);
    expect(day.json.data[0].visitState).toBe('completed');
  });
});

describe('протокол врача по шаблону (C-10)', () => {
  async function setup() {
    const ctx = makeApp();
    const doc = await ctx.login('doctor', DOCTOR);
    const t = (await ctx.call('GET', '/doctor/templates?branchId=2', doc)).json.data[0];
    const fill = (values: Record<string, string>) => t.sections.map((s: any) => ({ ...s, fields: s.fields.map((f: any) => ({ ...f, value: values[f.key] ?? '' })) }));
    return { ...ctx, doc, t, fill };
  }

  it('черновик не виден пациенту; подписанный виден, изменить нельзя', async () => {
    const { call, login, doc, t, fill } = await setup();
    const draft = await call('POST', '/doctor/protocols', doc, { appointmentId: 802, templateId: t.id, final: false, sections: fill({ '1.0': 'Жалоб нет', '2.0': 'Повторный приём через 2 недели' }) });
    expect(draft.status).toBe(200);
    expect(draft.json.data.source).toBe('local');
    expect(draft.json.data.appointmentLink).toBe('exact');
    const pat = await login('patient', OWNER);
    expect((await call('GET', '/patient/protocols', pat)).json.data.map((p: any) => p.id)).toEqual(['mydoc:701']);
    expect((await call('GET', '/doctor/appointments/802/protocol', doc)).json.data.id).toBe(draft.json.data.id);
    // Неподписанный черновик — в уведомлениях врача, без текста протокола; после подписи уведомление уходит.
    const notes = (await call('GET', '/doctor/notifications?branchId=2', doc)).json.data;
    expect(notes.map((n: any) => [n.id, n.title, n.link])).toEqual([[`draft:${draft.json.data.id}`, 'Протокол не подписан', 'mydoc://doctor/protocol/802']]);
    expect(JSON.stringify(notes)).not.toContain('Жалоб нет');

    const fin = await call('POST', '/doctor/protocols', doc, { appointmentId: 802, templateId: t.id, final: true, sections: fill({ '1.0': 'Жалоб нет', '2.0': 'Повторный приём через 2 недели', '2.1': 'Через месяц' }) });
    expect(fin.status).toBe(200);
    expect(fin.json.data.id).toBe(draft.json.data.id);
    const list = (await call('GET', '/patient/protocols', pat)).json.data;
    const mine = list.find((p: any) => p.id === fin.json.data.id);
    expect(mine.final).toBe(true);
    expect(mine.syncedToMis).toBe(false);
    expect(mine.sections[1].fields[0].value).toBe('Повторный приём через 2 недели');
    expect(JSON.stringify(mine)).not.toContain('templateId');
    expect((await call('GET', '/patient/protocols/' + encodeURIComponent(fin.json.data.id), pat)).status).toBe(200);
    expect((await call('GET', '/doctor/notifications?branchId=2', doc)).json.data).toEqual([]);
    expect((await call('POST', '/doctor/protocols', doc, { appointmentId: 802, templateId: t.id, final: false, sections: fill({ '1.0': 'правка' }) })).status).toBe(409);
  });

  it('проверка ввода: варианты, числа, чужая запись, чужой шаблон, лишние поля', async () => {
    const { call, doc, t, fill } = await setup();
    const bad = (values: Record<string, string>) => call('POST', '/doctor/protocols', doc, { appointmentId: 801, templateId: t.id, final: false, sections: fill(values) });
    expect((await bad({ '2.1': 'Завтра' })).status).toBe(400);
    expect((await bad({ '1.1': 'сто двадцать' })).status).toBe(400);
    expect((await bad({})).status).toBe(400);
    expect((await call('POST', '/doctor/protocols', doc, { appointmentId: 803, templateId: t.id, final: false, sections: fill({ '1.0': 'x' }) })).status).toBe(404);
    expect((await call('POST', '/doctor/protocols', doc, { appointmentId: 801, templateId: 'mydoc-structure:nope', final: false, sections: fill({ '1.0': 'x' }) })).status).toBe(400);
    const extra = [{ order: 9, title: 'Чужой раздел', fields: [{ key: '9.0', label: 'Подмена', type: 'input', required: false, value: 'x' }] }, ...fill({ '1.0': 'ok\u202e', '1.1': '120' })];
    const ok = await call('POST', '/doctor/protocols', doc, { appointmentId: 801, templateId: t.id, final: false, sections: extra });
    expect(ok.status).toBe(200);
    expect(ok.json.data.sections.map((s: any) => s.title)).not.toContain('Чужой раздел');
    expect(ok.json.data.sections[0].fields[0].value).toBe('ok');
    // Вариант с точкой на конце (черновики до 12.12) принимается и сохраняется без точки.
    const dotted = await call('POST', '/doctor/protocols', doc, { appointmentId: 801, templateId: t.id, final: false, sections: fill({ '2.1': 'Через месяц.' }) });
    expect(dotted.status).toBe(200);
    expect(dotted.json.data.sections[1].fields[1].value).toBe('Через месяц');
  });

  it('R37: черновик без обязательных полей сохраняется, подпись — только с ними', async () => {
    const { call, doc, t, fill } = await setup();
    const rec = t.sections.find((s: any) => s.title === 'Рекомендации');
    expect(rec.fields[0].required).toBe(true);
    expect(t.sections[0].fields.every((f: any) => !f.required || f.type === 'mkb')).toBe(true);
    const draft = await call('POST', '/doctor/protocols', doc, { appointmentId: 802, templateId: t.id, final: false, sections: fill({ '1.0': 'Жалоб нет' }) });
    expect(draft.status).toBe(200);
    const sign = await call('POST', '/doctor/protocols', doc, { appointmentId: 802, templateId: t.id, final: true, sections: fill({ '1.0': 'Жалоб нет' }) });
    expect(sign.status).toBe(400);
    expect(sign.json.error.message).toContain(rec.fields[0].label);
    const ok = await call('POST', '/doctor/protocols', doc, { appointmentId: 802, templateId: t.id, final: true, sections: fill({ '1.0': 'Жалоб нет', [rec.fields[0].key]: 'Повторный приём через 2 недели' }) });
    expect(ok.status).toBe(200);
  });

  it('пациент не сохраняет протоколы', async () => {
    const { call, login, t, fill } = await setup();
    const pat = await login('patient', OWNER);
    expect((await call('POST', '/doctor/protocols', pat, { appointmentId: 801, templateId: t.id, final: true, sections: fill({ '1.0': 'x' }) })).status).toBe(403);
  });
});
