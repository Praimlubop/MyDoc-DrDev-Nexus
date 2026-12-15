import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { signToken } from '../src/core/crypto.ts';
import { iinCheckDigit, parseIin } from '../src/core/iin.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';
import { altBudget, cancelNote } from '../src/routes/booking.ts';

// Синтетические данные. Телефоны и ИИН выдуманы; ИИН собраны с верной контрольной цифрой.
const SECRET = 'x'.repeat(32);
const GUEST = '77000000055';
const OWNER = '77000000001';
const STRANGER = '77000000066'; // не тестовый номер стенда
const DOCTOR = '77000000002';

function makeIin(yymmdd: string, c: number): string {
  for (let serial = 0; serial < 10000; serial++) {
    const first11 = `${yymmdd}${c}${String(serial).padStart(4, '0')}`;
    const check = iinCheckDigit(first11);
    if (check !== null) return `${first11}${check}`;
  }
  throw new Error('no iin');
}
const IIN_NEW = makeIin('900201', 4); // 01.02.1990, женщина
const IIN_OWNER = makeIin('850304', 3); // 04.03.1985, мужчина — карточка OWNER

const DAY = '2030-01-05';
const DAY_TS = Date.UTC(2030, 0, 5) / 1000 - 5 * 3600;

interface Patient { id: number; branch_id: number; fio: string; dob: string; sex: number; phone: string; iin: string | null; online_access: number; last_update_time: string }
interface Row { id: number; patient_id: number; master_id: number; branch_id: number; day: number; timefrom: number; timeto: number; status: number; rec_status: number; dateadd: number; comment: null; last_update_time: string; details: Array<{ detail_id: number; service_id: number; cost: number; serv_cost: number; duration: number; detail_status: number }> }

let patients: Patient[];
let journal: Row[];
let writes: Array<{ method: string; path: string; body?: any; query?: Record<string, string> }>;
/** Имитация гонки: поиск по ИИН ничего не находит, а MyDoc при записи находит существующую карточку. */
let hideIinSearch = false;
/** Врач, по которому /bookingavailability отвечает ошибкой MyDoc. */
let failAvailFor: number | null = null;
/** Запрос через другой шлюз, который успевает раньше: выполняется прямо перед нашей записью в MyDoc. */
let otherGatewayFirst: (() => void) | null = null;
let clock = Date.UTC(2030, 0, 1);

const REF: Record<string, unknown> = {
  branches: [{ id: 2, name: 'Филиал А', short_name: 'А', director: '', bin: '' }],
  services: [{ id: 10, branch_id: 2, cat_id: 1, name: 'Приём терапевта', cost: 8000, duration: 1800, isonline: 1, show_mydoc: 1, status: 1 }],
  users: [{ id: 437, fullname: 'Врач Тестовый', username: DOCTOR }],
  userpositions: [{ id: 1, user_id: 437, pos_id: 5, branch_id: 2 }],
  positions: [{ id: 5, branch_id: 2, name: 'Терапевт' }],
  patientsources: [{ id: 55, name: 'Интернет' }],
  countries: [{ id: 1 }],
  // Фильтр API по client_id/patient_id поддельный MyDoc не применяет: шлюз обязан отфильтровать сам.
  journalpayments: [
    { id: 801, parent_id: 0, operation_type: 'income', record_id: 502, client_id: 1001, money: '8000.00', status: 1, date: DAY_TS - 30 * 86400, branch_id: 2, check_id: 901 },
    { id: 802, parent_id: 801, operation_type: 'refund', record_id: 502, client_id: 1001, money: '2000.00', status: 1, date: DAY_TS - 29 * 86400, branch_id: 2, check_id: null },
    { id: 803, parent_id: 0, operation_type: 'income', record_id: 503, client_id: 1001, money: '5000.00', status: 0, date: DAY_TS - 20 * 86400, branch_id: 2 },
    { id: 804, parent_id: 0, operation_type: 'income', record_id: 900, client_id: 1999, money: '9000.00', status: 1, date: DAY_TS - 10 * 86400, branch_id: 2, check_id: 902 },
  ],
  paymentchecks: [
    { id: 901, parent_id: 0, number: '312000001', patient_id: 1001, money: 8000, type: 2, time: DAY_TS - 30 * 86400, url: 'https://consumer.oofd.kz?i=1', status: 1, branch_id: 2 },
    { id: 902, parent_id: 0, number: '312000002', patient_id: 1999, money: 9000, type: 2, time: DAY_TS - 10 * 86400, url: 'https://consumer.oofd.kz?i=2', status: 1, branch_id: 2 },
  ],
};

function reset() {
  clock = Date.UTC(2030, 0, 1);
  hideIinSearch = false;
  failAvailFor = null;
  otherGatewayFirst = null;
  writes = [];
  patients = [
    { id: 1001, branch_id: 2, fio: 'Владелец Карточки', dob: '04.03.1985', sex: 1, phone: OWNER, iin: IIN_OWNER, online_access: 1, last_update_time: '' },
  ];
  journal = [
    { id: 501, patient_id: 1001, master_id: 437, branch_id: 2, day: DAY_TS, timefrom: 36000, timeto: 37800, status: 1, rec_status: 1, dateadd: 0, comment: null, last_update_time: '', details: [{ detail_id: 1, service_id: 10, cost: 8000, serv_cost: 8000, duration: 1800, detail_status: 1 }] },
    { id: 502, patient_id: 1001, master_id: 437, branch_id: 2, day: DAY_TS - 30 * 86400, timefrom: 36000, timeto: 37800, status: 2, rec_status: 1, dateadd: 0, comment: null, last_update_time: '', details: [] },
    { id: 900, patient_id: 1999, master_id: 437, branch_id: 2, day: DAY_TS, timefrom: 39600, timeto: 41400, status: 1, rec_status: 1, dateadd: 0, comment: null, last_update_time: '', details: [] },
  ];
}

const ok = (data: unknown) => new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data }), { status: 200 });

function fakeFetch(): typeof fetch {
  return async (input, init) => {
    await new Promise((r) => setTimeout(r, 1)); // настоящая сеть: ответы приходят не сразу, запросы перемежаются
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    const q = url.searchParams;
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      writes.push({ method, path, body, query: Object.fromEntries(q) });
      if (method === 'POST' && path === 'appointments') {
        otherGatewayFirst?.();
        otherGatewayFirst = null;
        // MyDoc не даёт занять одно время у врача дважды (GET_LOCK и проверка пересечений).
        const [fh, fm] = String(body.time_from).split(':').map(Number);
        const fday = Date.UTC(Number(body.day.slice(0, 4)), Number(body.day.slice(5, 7)) - 1, Number(body.day.slice(8, 10))) / 1000 - 5 * 3600;
        if (journal.some((r) => r.rec_status !== 0 && r.master_id === body.master_id && r.day === fday && r.timefrom === fh * 3600 + fm * 60)) {
          return new Response(JSON.stringify({ IsSuccess: false, Error: 'Выбранное время уже занято', Data: null }), { status: 200 });
        }
        let patient = body.cl_id ? patients.find((p) => p.id === body.cl_id) : patients.find((p) => p.iin && p.iin === body.cl_iin);
        const isNew = !patient;
        if (!patient) {
          patient = { id: 2000 + patients.length, branch_id: body.branch_id, fio: body.cl_name, dob: body.cl_dob, sex: Number(body.cl_sex), phone: body.cl_phone, iin: body.cl_iin ?? null, online_access: 1, last_update_time: '' };
          patients.push(patient);
        } else if (!body.cl_id && body.cl_need_update !== 0) {
          patient.phone = body.cl_phone; // так MyDoc поступает по умолчанию (cl_need_update=1)
        }
        const id = 600 + journal.length;
        const [h, m] = String(body.time_from).split(':').map(Number);
        journal.push({ id, patient_id: patient.id, master_id: body.master_id, branch_id: body.branch_id, day: Date.UTC(Number(body.day.slice(0, 4)), Number(body.day.slice(5, 7)) - 1, Number(body.day.slice(8, 10))) / 1000 - 5 * 3600, timefrom: h * 3600 + m * 60, timeto: h * 3600 + m * 60 + 1800, status: 1, rec_status: 1, dateadd: 0, comment: null, last_update_time: '', details: [{ detail_id: 9, service_id: 10, cost: 8000, serv_cost: 8000, duration: 1800, detail_status: 1 }] });
        return ok({ id, day: body.day, time_from: body.time_from, time_to: '10:30', master_id: body.master_id, patient_id: patient.id, is_new_patient: isNew, total_cost: 8000, duration: 1800 });
      }
      const m = /^appointments\/(\d+)$/.exec(path);
      const row = m ? journal.find((r) => r.id === Number(m[1])) : undefined;
      if (method === 'DELETE' && row) {
        row.rec_status = 0;
        row.last_update_time = new Date(clock + 5 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
        return ok({ id: row.id, status: 0 });
      }
      if (method === 'PATCH' && row) {
        row.timefrom = Number(body.time_from.slice(0, 2)) * 3600;
        return ok({ id: row.id });
      }
      return new Response(JSON.stringify({ IsSuccess: false, Error: 'не найден', Data: null }), { status: 200 });
    }
    if (path === 'bookingavailability') {
      // Врач 437: окна 09:00–12:00 и 14:00–16:00 по дням из списка; врач 438 — только 03.01 10:00–11:00.
      const staff = Number(q.get('staff_id'));
      if (staff === failAvailFor) return new Response(JSON.stringify({ IsSuccess: false, Error: 'сбой', Data: null }), { status: 200 });
      const dates = staff === 437 ? ['2030-01-02', '2030-01-04', '2030-01-05'] : ['2030-01-03'];
      const date = q.get('datetime') ?? dates[0];
      const has = dates.includes(date);
      const slots = !has ? [] : staff === 437
        ? [{ from: 32400, to: 43200, from_time: '09:00', to_time: '12:00' }, { from: 50400, to: 57600, from_time: '14:00', to_time: '16:00' }]
        : [{ from: 36000, to: 39600, from_time: '10:00', to_time: '11:00' }];
      return ok({ date, date_ts: null, master_id: staff, service_ids: [10], min_duration: 1800, slots, available_dates: dates });
    }
    if (path === 'bookingstaff') {
      return ok([437, 438].map((id) => ({ id, fullname: `Врач ${id}`, position: 'Терапевт', photo: null, reviews_count: 0, rating: null, duration: 1800, cost: 8000, sort: null })));
    }
    let data: unknown = REF[path] ?? [];
    if (path === 'patients') {
      data = patients.filter(
        (p) =>
          (!q.get('phone') || p.phone === q.get('phone')) &&
          (!q.get('id') || String(p.id) === q.get('id')) &&
          (!q.get('iin') || (!hideIinSearch && p.iin === q.get('iin'))),
      );
    }
    if (path === 'journal') data = journal.filter((r) => !q.get('patient_id') || String(r.patient_id) === q.get('patient_id'));
    return ok(data);
  };
}

function makeApp(env: Record<string, string> = {}, maxConcurrent = 1) {
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, TENANTS, () => new MyDocClient({ token: 'test', minIntervalMs: 0, maxConcurrent, fetchImpl: fakeFetch(), now: () => clock }));
  const store = new Store();
  const app = createApp(
    {
      SESSION_SECRET: SECRET,
      DEMO_MODE: '1',
      DEMO_PASSWORD: 'demo-pass',
      DEMO_PHONES: [GUEST, OWNER, DOCTOR].join(','),
      DEMO_PATIENT_PHONE: OWNER,
      DEMO_DOCTOR_PHONE: DOCTOR,
      DEMO_GUEST_PHONE: GUEST,
      ...env,
    },
    { registry, store, now: () => clock },
  );
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await app.request(`/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { app, store, call };
}

const ticketFor = (phone: string, exp = clock + 20 * 60_000) => signToken(SECRET, { phone, t: 'booking', exp });

async function ticketByOtp(call: ReturnType<typeof makeApp>['call'], phone: string) {
  const otp = await call('POST', '/auth/otp', { phone, purpose: 'booking' });
  const v = await call('POST', '/auth/otp/verify', { otpId: otp.json.data.otpId, code: otp.json.data.demoCode });
  return v.json.data.bookingTicket as string;
}

const guestBody = (ticket: string, over: Record<string, unknown> = {}) => ({
  bookingTicket: ticket,
  branchId: 2,
  doctorId: 437,
  serviceIds: [10],
  day: DAY,
  timeFrom: '12:00',
  fullName: 'Гостева Анна',
  birthDate: '01.02.1990',
  sex: 'female',
  resident: true,
  iin: IIN_NEW,
  idempotencyKey: 'key-00000001',
  ...over,
});

beforeEach(reset);

describe('ИИН', () => {
  it('проверяет контрольную цифру, дату и пол', () => {
    expect(parseIin(IIN_NEW)).toEqual({ birthDate: '1990-02-01', sex: 'female' });
    const broken = IIN_NEW.slice(0, 11) + String((Number(IIN_NEW[11]) + 1) % 10);
    expect(parseIin(broken)).toBeNull();
    expect(parseIin('123456789012')).toBeNull();
    expect(parseIin('12345')).toBeNull();
  });
});

describe('запись гостя: личность проверяется до записи', () => {
  it('два одновременных запроса гостя по одному билету: одна запись, второй получает отказ', async () => {
    const { call } = makeApp();
    const ticket = await ticketByOtp(call, GUEST);
    const [a, b] = await Promise.all([
      call('POST', '/booking/guest', guestBody(ticket, { idempotencyKey: 'key-00000093' })),
      call('POST', '/booking/guest', guestBody(ticket, { idempotencyKey: 'key-00000094' })),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 401]);
    expect(writes.filter((w) => w.method === 'POST')).toHaveLength(1);
  });

  it('новый пациент: запись, карточка без обновления чужих данных, сессия', async () => {
    const { call } = makeApp();
    const ticket = await ticketByOtp(call, GUEST);
    const r = await call('POST', '/booking/guest', guestBody(ticket));
    expect(r.status).toBe(200);
    expect(r.json.data.isNewPatient).toBe(true);
    // Временный пароль: тестовому номеру — в ответе (в пилоте — в WhatsApp), им можно войти.
    expect(r.json.data.passwordIssued).toBe(true);
    expect(r.json.data.demoPassword).toMatch(/^[a-z2-9]{10}$/);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: GUEST, password: r.json.data.demoPassword })).status).toBe(200);
    // Автоматический временный пароль не закрывает демо-пароль тестового номера.
    expect((await call('POST', '/auth/login', { role: 'patient', phone: GUEST, password: 'demo-pass' })).status).toBe(200);
    expect(r.json.data.appointment).toMatchObject({ day: DAY, timeFrom: '12:00', doctorName: 'Врач Тестовый', status: 'waiting' });
    const post = writes.find((w) => w.method === 'POST')!;
    expect(post.body).toMatchObject({ cl_need_update: 0, cl_phone: GUEST, cl_iin: IIN_NEW, source: 55, service_ids: '10' });
    const me = await call('GET', '/me', undefined, r.json.data.session.accessToken);
    expect(me.json.data.patient.fullName).toBe('Гостева Анна');
    // Временный пароль человек не знает (в пилоте он в WhatsApp): для профиля это «пароль ещё не задан».
    expect(me.json.data.auth.hasPassword).toBe(false);
    const list = await call('GET', '/patient/appointments?scope=upcoming', undefined, r.json.data.session.accessToken);
    expect(list.json.data.map((a: any) => a.id)).toEqual([r.json.data.appointment.id]);
  });

  it('чужой ИИН со своим телефоном: отказ, в MyDoc ничего не записано, сессии нет', async () => {
    const { call } = makeApp();
    const ticket = await ticketByOtp(call, GUEST);
    const r = await call('POST', '/booking/guest', guestBody(ticket, { iin: IIN_OWNER, birthDate: '04.03.1985', sex: 'male', fullName: 'Владелец Карточки' }));
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('IDENTITY_MISMATCH');
    expect(writes).toEqual([]);
    expect(patients.find((p) => p.id === 1001)!.phone).toBe(OWNER);
    expect(JSON.stringify(r.json)).not.toContain('accessToken');
  });

  it('свой ИИН и свой телефон: запись на существующую карточку без передачи личных данных', async () => {
    const { call } = makeApp();
    const ticket = await ticketByOtp(call, OWNER);
    const r = await call('POST', '/booking/guest', guestBody(ticket, { iin: IIN_OWNER, birthDate: '04.03.1985', sex: 'male', fullName: 'Владелец Карточки' }));
    expect(r.status).toBe(200);
    expect(r.json.data.isNewPatient).toBe(false);
    const post = writes.find((w) => w.method === 'POST')!;
    expect(post.body.cl_id).toBe(1001);
    expect(post.body.cl_name).toBeUndefined();
  });

  it('если MyDoc всё же привязал запись к чужой карточке — запись отменяется, сессии нет', async () => {
    const { call } = makeApp();
    hideIinSearch = true;
    const ticket = await ticketByOtp(call, GUEST);
    const r = await call('POST', '/booking/guest', guestBody(ticket, { iin: IIN_OWNER, birthDate: '04.03.1985', sex: 'male', fullName: 'Владелец Карточки' }));
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('IDENTITY_MISMATCH');
    expect(writes.map((w) => w.method)).toEqual(['POST', 'DELETE']);
    expect(patients.find((p) => p.id === 1001)!.phone).toBe(OWNER); // благодаря cl_need_update=0
  });

  it('ошибки в ИИН, дате рождения, поле и времени отклоняются до обращения к MyDoc', async () => {
    const { call } = makeApp();
    const ticket = await ticketByOtp(call, GUEST);
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ iin: '123456789012' }, /ИИН/],
      [{ birthDate: '02.02.1990' }, /не совпадает с ИИН/],
      [{ sex: 'male' }, /Пол не совпадает/],
      [{ fullName: 'A' }, /фамилию и имя/],
      [{ day: '2029-12-31' }, /уже прошло/],
      [{ serviceIds: [] }, /услуг/],
      [{ idempotencyKey: 'x' }, /ключа/],
    ];
    for (const [over, msg] of cases) {
      const r = await call('POST', '/booking/guest', guestBody(ticket, over));
      expect(r.status, JSON.stringify(over)).toBe(400);
      expect(r.json.error.message).toMatch(msg);
    }
    expect(writes).toEqual([]);
  });

  it('повтор того же нажатия не создаёт вторую запись; билет одноразовый', async () => {
    const { call, store } = makeApp();
    const ticket = await ticketByOtp(call, GUEST);
    const a = await call('POST', '/booking/guest', guestBody(ticket));
    const b = await call('POST', '/booking/guest', guestBody(ticket));
    expect(b.json.data.appointment.id).toBe(a.json.data.appointment.id);
    // В журнале идемпотентности нет ни токенов сессии, ни пароля; повтор получает новую рабочую сессию.
    const journalText = JSON.stringify(store.values('idem'));
    for (const secret of [a.json.data.session.accessToken, a.json.data.session.refreshToken, a.json.data.demoPassword]) expect(journalText).not.toContain(secret);
    expect(b.json.data.session.refreshToken).not.toBe(a.json.data.session.refreshToken);
    expect(b.json.data.demoPassword).toBeUndefined();
    expect((await call('GET', '/patient/appointments?scope=upcoming', undefined, b.json.data.session.accessToken)).json.data.map((x: any) => x.id)).toContain(a.json.data.appointment.id);
    expect(writes.filter((w) => w.method === 'POST')).toHaveLength(1);
    // Повторы не множат сессии: сессия из прошлого ответа гаснет, работает только последняя.
    expect((await call('GET', '/patient/appointments?scope=upcoming', undefined, a.json.data.session.accessToken)).status).toBe(401);
    const c = await call('POST', '/booking/guest', guestBody(ticket, { idempotencyKey: 'key-00000002', timeFrom: '14:00' }));
    expect(c.status).toBe(401);
    // Человек подтвердил телефон заново (новый билет) — повтор с тем же ключом отдаёт ту же запись, прошлая сессия гаснет.
    const other = await ticketFor(GUEST, clock + 19 * 60_000);
    const d = await call('POST', '/booking/guest', guestBody(other));
    expect(d.json.data.appointment.id).toBe(a.json.data.appointment.id);
    expect((await call('GET', '/patient/appointments?scope=upcoming', undefined, b.json.data.session.accessToken)).status).toBe(401);
    expect(writes.filter((w) => w.method === 'POST')).toHaveLength(1);
    // Без действующего подтверждения телефона ключ повтора сессию не даёт.
    clock += 21 * 60_000;
    expect((await call('POST', '/booking/guest', guestBody(ticket))).status).toBe(401);
    expect((await call('POST', '/booking/guest', { ...guestBody(ticket), bookingTicket: undefined })).status).toBe(401);
  });

  it('просроченный или поддельный билет не принимается', async () => {
    const { call } = makeApp();
    expect((await call('POST', '/booking/guest', guestBody(await ticketFor(GUEST, clock - 1)))).status).toBe(401);
    expect((await call('POST', '/booking/guest', guestBody(await signToken('y'.repeat(32), { phone: GUEST, t: 'booking', exp: clock + 60_000 })))).status).toBe(401);
    expect(writes).toEqual([]);
  });

  it('на демо-стенде записывать могут только тестовые номера', async () => {
    const { call } = makeApp();
    const r = await call('POST', '/booking/guest', guestBody(await ticketFor(STRANGER)));
    expect(r.status).toBe(403);
    expect(writes).toEqual([]);
  });
});

describe('записи пациента', () => {
  async function owner(env: Record<string, string> = {}) {
    const ctx = makeApp(env);
    const login = await ctx.call('POST', '/auth/login', { role: 'patient', phone: OWNER, password: 'demo-pass' });
    return { ...ctx, token: login.json.data.accessToken as string };
  }

  it('список: предстоящие и прошедшие, только свои', async () => {
    const { call, token } = await owner();
    const up = await call('GET', '/patient/appointments?scope=upcoming', undefined, token);
    expect(up.json.data.map((a: any) => a.id)).toEqual([501]);
    const past = await call('GET', '/patient/appointments?scope=past', undefined, token);
    expect(past.json.data.map((a: any) => a.id)).toEqual([502]);
    // В день приёма после его окончания запись уходит в прошедшие.
    clock = Date.UTC(2030, 0, 5, 6, 0); // 11:00 по Алматы, приём 501 был 10:00–10:30
    const again = await call('POST', '/auth/login', { role: 'patient', phone: OWNER, password: 'demo-pass' }); // токен за 4 дня истёк
    expect((await call('GET', '/patient/appointments?scope=upcoming', undefined, again.json.data.accessToken)).json.data).toEqual([]);
  });

  it('новая запись — на карточку из сессии', async () => {
    const { call, token } = await owner();
    const r = await call('POST', '/patient/appointments', { branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom: '15:00', idempotencyKey: 'key-00000003' }, token);
    expect(r.status).toBe(200);
    expect(writes[0].body.cl_id).toBe(1001);
  });

  it('запись по шагу плана — на карточку этого шага, а не на первую; чужой, неподтверждённый шаг и другая услуга отклоняются', async () => {
    patients.push({ ...patients[0], id: 1002, iin: null });
    const { call, token, store } = await owner();
    const step = (id: string, patientId: number, status = 'confirmed') => store.set('care_steps', id, { id, tenantId: 'md', patientId, status, match: { serviceId: 10 } });
    step('st-own', 1002);
    step('st-draft', 1002, 'suggested');
    step('st-foreign', 4242);
    const body = (carePlanStepId: string, key: string, serviceIds = [10]) => ({ branchId: 2, doctorId: 437, serviceIds, day: DAY, timeFrom: '15:00', idempotencyKey: key, carePlanStepId });
    expect((await call('POST', '/patient/appointments', body('st-foreign', 'key-00000201'), token)).status).toBe(404);
    expect((await call('POST', '/patient/appointments', body('st-draft', 'key-00000202'), token)).status).toBe(404);
    expect((await call('POST', '/patient/appointments', body('st-missing', 'key-00000203'), token)).status).toBe(404);
    expect((await call('POST', '/patient/appointments', body('st-own', 'key-00000204', [11]), token)).status).toBe(400);
    expect(writes).toEqual([]);
    const ok = await call('POST', '/patient/appointments', body('st-own', 'key-00000205'), token);
    expect(ok.status).toBe(200);
    expect(writes[0].body.cl_id).toBe(1002);
  });

  it('медицинское условие шага решает врач: прямой запрос записи по такому шагу отклоняется, бытовое — нет', async () => {
    const { call, token, store } = await owner();
    const step = (id: string, extra: Record<string, unknown>) => store.set('care_steps', id, { id, tenantId: 'md', patientId: 1001, status: 'confirmed', match: { serviceId: 10 }, ...extra });
    step('st-clinical', { condition: 'При повышении давления' });
    step('st-vague', { condition: 'При необходимости' });
    step('st-everyday', { condition: 'После возвращения из отпуска' });
    step('st-doctor-said', { condition: 'При необходимости', conditionKindByDoctor: 'everyday' });
    const body = (carePlanStepId: string, key: string, timeFrom: string) => ({ branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom, idempotencyKey: key, carePlanStepId });
    expect((await call('POST', '/patient/appointments', body('st-clinical', 'key-00000301', '15:00'), token)).status).toBe(409);
    expect((await call('POST', '/patient/appointments', body('st-vague', 'key-00000302', '15:00'), token)).status).toBe(409);
    expect(writes).toEqual([]);
    expect((await call('POST', '/patient/appointments', body('st-everyday', 'key-00000303', '15:00'), token)).status).toBe(200);
    expect((await call('POST', '/patient/appointments', body('st-doctor-said', 'key-00000304', '15:30'), token)).status).toBe(200);
  });

  it('повтор с новым ключом на тот же слот (ответ потерялся или другой шлюз) не создаёт вторую запись', async () => {
    const { call, token } = await owner();
    // Запись 501 уже есть: тот же пациент, врач, филиал, день и 10:00.
    const r = await call('POST', '/patient/appointments', { branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom: '10:00', idempotencyKey: 'key-00000077' }, token);
    expect(r.status).toBe(200);
    expect(r.json.data.id).toBe(501);
    expect(writes).toEqual([]);
    // Отменённая запись на то же время новой не мешает.
    journal.find((x) => x.id === 501)!.rec_status = 0;
    const again = await call('POST', '/patient/appointments', { branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom: '10:00', idempotencyKey: 'key-00000078' }, token);
    expect(again.status).toBe(200);
    expect(again.json.data.id).not.toBe(501);
    expect(writes.filter((w) => w.method === 'POST')).toHaveLength(1);
  });

  it('два одновременных запроса с разными ключами на один слот создают одну запись', async () => {
    const { call, token } = await owner();
    const body = (k: string) => ({ branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom: '15:30', idempotencyKey: k });
    const [a, b] = await Promise.all([call('POST', '/patient/appointments', body('key-00000091'), token), call('POST', '/patient/appointments', body('key-00000092'), token)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.json.data.id).toBe(b.json.data.id);
    expect(writes.filter((w) => w.method === 'POST')).toHaveLength(1);
  });

  it('тот же пациент успел записаться через другой шлюз: «время занято» превращается в его запись', async () => {
    const { call, token } = await owner();
    const day = DAY_TS;
    const ownerId = journal.find((x) => x.id === 501)!.patient_id;
    otherGatewayFirst = () => journal.push({ ...journal.find((x) => x.id === 501)!, id: 777, patient_id: ownerId, day, timefrom: 13 * 3600, timeto: 13 * 3600 + 1800, rec_status: 1 });
    const r = await call('POST', '/patient/appointments', { branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom: '13:00', idempotencyKey: 'key-00000095' }, token);
    expect(r.status).toBe(200);
    expect(r.json.data.id).toBe(777);
    // Время занял другой пациент — честная ошибка, а не чужая запись.
    otherGatewayFirst = () => journal.push({ ...journal.find((x) => x.id === 501)!, id: 778, patient_id: 99999, day, timefrom: 14 * 3600, timeto: 14 * 3600 + 1800, rec_status: 1 });
    const busy = await call('POST', '/patient/appointments', { branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom: '14:00', idempotencyKey: 'key-00000096' }, token);
    expect(busy.status).toBe(409);
  });

  it('чужую запись нельзя отменить или перенести: 404 и ни одного запроса в MyDoc', async () => {
    const { call, token } = await owner();
    expect((await call('DELETE', '/patient/appointments/900', undefined, token)).status).toBe(404);
    expect((await call('PATCH', '/patient/appointments/900', { day: DAY, timeFrom: '16:00', doctorId: 437, serviceIds: [10] }, token)).status).toBe(404);
    expect(writes).toEqual([]);
  });

  it('свою запись можно отменить, прошедшую — нельзя', async () => {
    const { call, token } = await owner();
    expect((await call('DELETE', '/patient/appointments/502', undefined, token)).status).toBe(409);
    const r = await call('DELETE', '/patient/appointments/501?reason=feeling_better', undefined, token);
    expect(r.status).toBe(200);
    expect(r.json.data.status).toBe('cancelled');
    expect(writes).toHaveLength(1);
    expect(writes[0].query).toMatchObject({ branch_id: '2' });
    // Причина уходит в «Результат звонка» списка отмен кабинета (проверено на стенде 12.12).
    expect(writes[0].query?.calling_res).toMatch(/^Звонка не было/);
    expect(writes[0].query?.calling_res).toContain('стало лучше');
    expect((await call('DELETE', '/patient/appointments/501', undefined, token)).status).toBe(409);
  });

  it('перенос своей записи', async () => {
    const { call, token } = await owner();
    const r = await call('PATCH', '/patient/appointments/501', { day: DAY, timeFrom: '16:00', doctorId: 437, serviceIds: [10] }, token);
    expect(r.status).toBe(200);
    expect(writes[0]).toMatchObject({ method: 'PATCH', path: 'appointments/501', body: { day: DAY, time_from: '16:00', master_id: 437, service_ids: '10' } });
  });

  it('врач не открывает записи пациента через маршруты пациента', async () => {
    const { call } = makeApp();
    const doc = await call('POST', '/auth/login', { role: 'doctor', phone: DOCTOR, password: 'demo-pass' });
    expect((await call('GET', '/patient/appointments', undefined, doc.json.data.accessToken)).status).toBe(403);
  });

  it('лимит изменений на демо-стенде', async () => {
    const { call, token } = await owner({ DEMO_WRITES_PER_HOUR: '1' });
    expect((await call('DELETE', '/patient/appointments/501', undefined, token)).status).toBe(200);
    const r = await call('POST', '/patient/appointments', { branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom: '17:00', idempotencyKey: 'key-00000004' }, token);
    expect(r.status).toBe(429);
    expect(writes).toHaveLength(1);
  });
});

describe('общий демо-аккаунт: эксперты не мешают друг другу', () => {
  const demoPatient = async (ctx: ReturnType<typeof makeApp>) => (await ctx.call('POST', '/auth/demo', { role: 'patient' })).json.data.accessToken as string;
  const book = (ctx: ReturnType<typeof makeApp>, token: string, time: string, key: string) =>
    ctx.call('POST', '/patient/appointments', { branchId: 2, doctorId: 437, serviceIds: [10], day: DAY, timeFrom: time, idempotencyKey: key }, token);

  it('отменить и перенести можно только запись своей сессии; записи демо-пациента и чужие — 403 без запросов в MyDoc', async () => {
    const ctx = makeApp();
    const a = await demoPatient(ctx);
    const b = await demoPatient(ctx);
    expect((await ctx.call('DELETE', '/patient/appointments/501', undefined, a)).status).toBe(403);
    expect((await ctx.call('PATCH', '/patient/appointments/501', { day: DAY, timeFrom: '16:00', doctorId: 437, serviceIds: [10] }, a)).status).toBe(403);
    expect(writes).toEqual([]);
    const mine = await book(ctx, a, '17:00', 'key-00000201');
    expect(mine.status).toBe(200);
    const id = mine.json.data.id;
    expect((await ctx.call('DELETE', `/patient/appointments/${id}`, undefined, b)).status).toBe(403);
    expect((await ctx.call('PATCH', `/patient/appointments/${id}`, { day: DAY, timeFrom: '16:00', doctorId: 437, serviceIds: [10] }, b)).status).toBe(403);
    expect((await ctx.call('DELETE', `/patient/appointments/${id}`, undefined, a)).status).toBe(200);
  });

  it('лимит на сессию не съедает лимит другого эксперта; общий предел остаётся', async () => {
    const ctx = makeApp({ DEMO_SESSION_WRITES_PER_HOUR: '1', DEMO_WRITES_PER_HOUR: '2' });
    const a = await demoPatient(ctx);
    const b = await demoPatient(ctx);
    const c = await demoPatient(ctx);
    expect((await book(ctx, a, '17:00', 'key-00000211')).status).toBe(200);
    expect((await book(ctx, a, '17:30', 'key-00000212')).status).toBe(429);
    expect((await book(ctx, b, '18:00', 'key-00000213')).status).toBe(200);
    expect((await book(ctx, c, '18:30', 'key-00000214')).status).toBe(429); // общий предел 2 в час
  });
});

describe('быстрый демо-вход', () => {
  it('кнопки пациента и врача ведут только в назначенные тестовые аккаунты', async () => {
    const { call } = makeApp();
    const health = await call('GET', '/health');
    expect(health.json.data.demo).toEqual({ patientLogin: true, doctorLogin: true, guestPhone: GUEST });
    const p = await call('POST', '/auth/demo', { role: 'patient' });
    const me = await call('GET', '/me', undefined, p.json.data.accessToken);
    expect(me.json.data.auth).toEqual({ provider: 'gateway', method: 'demo', demo: true, hasPassword: false });
    expect(me.json.data.patient.records.map((x: any) => x.patientId)).toEqual([1001]);
    const d = await call('POST', '/auth/demo', { role: 'doctor' });
    expect(d.json.data.roles).toEqual(['doctor']);
  });

  it('выключен вне демо-режима и для номеров не из списка', async () => {
    const off = makeApp({ DEMO_MODE: '0' });
    expect((await off.call('POST', '/auth/demo', { role: 'patient' })).status).toBe(404);
    expect((await off.call('GET', '/health')).json.data.demo).toBeUndefined();
    const notListed = makeApp({ DEMO_PATIENT_PHONE: STRANGER });
    expect((await notListed.call('POST', '/auth/demo', { role: 'patient' })).status).toBe(404);
  });

  it('демо-режим не запускается поверх подписчика, который не помечен как тестовый', () => {
    const real = TENANTS.map((t) => ({ ...t, testStand: false }));
    const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, real, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fakeFetch() }));
    expect(() => createApp({ SESSION_SECRET: SECRET, DEMO_MODE: '1' }, { registry, store: new Store() })).toThrow(/testStand/);
  });
});

describe('текст отмены для кабинета клиники', () => {
  it('прямо говорит, что звонка не было, и не путается с итогом обзвона', () => {
    const n = cancelNote('inconvenient_time', 'Перенесу позже');
    expect(n.callingRes).toBe('Звонка не было: пациент сам отменил запись в мобильном приложении. Причина: неудобное время. Комментарий пациента: «Перенесу позже».');
    expect(n.comment).toMatch(/^Отменено пациентом в мобильном приложении\./);
  });
  it('неизвестную причину не пишет, комментарий чистит и обрезает', () => {
    const n = cancelNote('<script>', 'a\nb\u0007c' + 'x'.repeat(300));
    expect(n.callingRes).not.toContain('Причина');
    expect(n.callingRes).not.toMatch(/[\n\u0007]/);
    expect(n.callingRes.length).toBeLessThan(320);
    for (const proto of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) expect(cancelNote(proto).callingRes).not.toContain('Причина');
    expect(cancelNote().callingRes).toBe('Звонка не было: пациент сам отменил запись в мобильном приложении.');
  });
});

describe('текст отмены: эмодзи и невидимые символы', () => {
  it('обрезка не режет эмодзи пополам, адрес для MyDoc собирается', () => {
    const n = cancelNote('other', 'а'.repeat(199) + '😀😀');
    expect(() => encodeURIComponent(n.callingRes)).not.toThrow();
    expect(n.callingRes).toContain('😀»');
  });
  it('управляющие C1 и смена направления текста удаляются', () => {
    const n = cancelNote(undefined, 'abc\u0085def\u202Eghi\u200B');
    expect(n.callingRes).toContain('«abc def ghi»');
  });
});

describe('бюджет маршрута альтернатив', () => {
  it('останавливается по числу запросов и по времени', () => {
    const b = altBudget(2, 1000, () => 0);
    expect([b.take(), b.take(), b.take()]).toEqual([true, true, false]);
    expect(b.exhausted).toBe(true);
    let t = 0;
    const timed = altBudget(10, 1000, () => t);
    expect(timed.take()).toBe(true);
    t = 1000;
    expect(timed.take()).toBe(false);
  });
});

describe('альтернативные окна: перенос и повторная запись', () => {
  async function login() {
    const ctx = makeApp();
    const r = await ctx.call('POST', '/auth/login', { role: 'patient', phone: OWNER, password: 'demo-pass' });
    return { ...ctx, token: r.json.data.accessToken as string };
  }

  it('ближайшие дни того же врача, по два начала на день: утро и позже', async () => {
    const { call, token } = await login();
    const r = await call('GET', '/patient/appointments/501/alternatives?limit=6', undefined, token);
    expect(r.status).toBe(200);
    const s = r.json.data.suggestions.map((x: any) => `${x.day} ${x.timeFrom}`);
    expect(s).toEqual(['2030-01-02 09:00', '2030-01-02 14:00', '2030-01-04 09:00', '2030-01-04 14:00', '2030-01-05 09:00', '2030-01-05 14:00']);
    expect(r.json.data.suggestions.every((x: any) => x.sameDoctor && x.doctorId === 437 && x.serviceIds[0] === 10)).toBe(true);
    expect(r.json.data.otherDoctors).toEqual([]);
    expect(writes).toEqual([]);
  });

  it('с otherDoctors=1 — ближайшее окно у другого врача; после отмены тоже работает', async () => {
    const { call, token } = await login();
    expect((await call('DELETE', '/patient/appointments/501', undefined, token)).status).toBe(200);
    const r = await call('GET', '/patient/appointments/501/alternatives?limit=2&otherDoctors=1', undefined, token);
    expect(r.status).toBe(200);
    expect(r.json.data.suggestions).toHaveLength(2);
    expect(r.json.data.otherDoctors.map((x: any) => [x.doctorId, x.day, x.timeFrom, x.sameDoctor])).toEqual([[438, '2030-01-03', '10:00', false]]);
  });

  it('сбой MyDoc по другому врачу не ломает ответ: окна своего врача остаются, partial=true', async () => {
    const { call, token } = await login();
    failAvailFor = 438;
    const r = await call('GET', '/patient/appointments/501/alternatives?limit=2&otherDoctors=1', undefined, token);
    expect(r.status).toBe(200);
    expect(r.json.data.suggestions).toHaveLength(2);
    expect(r.json.data.otherDoctors).toEqual([]);
    expect(r.json.data.partial).toBe(true);
  });

  it('дробный limit округляется вниз; снятые с записи услуги не переносятся', async () => {
    const { call, token } = await login();
    const row = journal.find((x) => x.id === 501)!;
    row.details.push({ ...row.details[0], detail_id: 9999, service_id: 77, detail_status: 0 });
    const r = await call('GET', '/patient/appointments/501/alternatives?limit=2.5', undefined, token);
    expect(r.json.data.suggestions).toHaveLength(2);
    expect(r.json.data.suggestions.every((x: any) => x.serviceIds.join() === '10')).toBe(true);
  });

  it('чужая запись — 404, без входа — 401', async () => {
    const { call, token } = await login();
    expect((await call('GET', '/patient/appointments/900/alternatives', undefined, token)).status).toBe(404);
    expect((await call('GET', '/patient/appointments/501/alternatives')).status).toBe(401);
  });

  it('перенос в предложенное окно сохраняет номер записи', async () => {
    const { call, token } = await login();
    const alt = (await call('GET', '/patient/appointments/501/alternatives', undefined, token)).json.data.suggestions[0];
    const r = await call('PATCH', '/patient/appointments/501', { day: alt.day, timeFrom: alt.timeFrom, doctorId: alt.doctorId, serviceIds: alt.serviceIds }, token);
    expect(r.status).toBe(200);
    expect(r.json.data.id).toBe(501);
    expect(writes.map((w) => w.method)).toEqual(['PATCH']);
  });
});

describe('платежи, документы, бонусы, оплата и уведомления пациента', () => {
  async function owner() {
    const ctx = makeApp();
    const login = await ctx.call('POST', '/auth/login', { role: 'patient', phone: OWNER, password: 'demo-pass' });
    return { ...ctx, token: login.json.data.accessToken as string };
  }

  it('платежи: только свои и действующие, возврат отдельно, чек ОФД привязан', async () => {
    const { call, token } = await owner();
    const r = await call('GET', '/patient/payments?branchId=2', undefined, token);
    expect(r.status).toBe(200);
    expect(r.json.data.map((p: any) => [p.id, p.kind, p.amount, p.hasReceipt])).toEqual([[802, 'refund', 2000, false], [801, 'income', 8000, true]]);
    expect(r.json.data[1]).toMatchObject({ appointmentId: 502, receiptUrl: 'https://consumer.oofd.kz?i=1', source: 'live', tenantId: 'md' });
    expect((await call('GET', '/patient/payments?branchId=19', undefined, token)).json.data).toEqual([]);
    expect((await call('GET', '/patient/payments')).status).toBe(401);
  });

  it('документы и платежи: несколько карточек на телефоне — у каждой своя карточка, образец на карточку, id без повторов', async () => {
    patients.push({ ...patients[0], id: 1002, iin: null, fio: 'Второй Пациент' });
    const { call, token, app } = await owner();
    const docs = (await call('GET', '/patient/documents?branchId=2', undefined, token)).json.data;
    const consents = docs.filter((d: any) => d.kind === 'consent');
    expect(consents.map((d: any) => d.patientId).sort()).toEqual([1001, 1002]);
    expect(docs.filter((d: any) => d.kind === 'offer')).toHaveLength(2);
    expect(new Set(docs.map((d: any) => d.id)).size).toBe(docs.length);
    expect(docs.every((d: any) => d.tenantId === 'md' && typeof d.patientId === 'number')).toBe(true);
    // Образец открывается с ФИО своей карточки.
    const second = consents.find((d: any) => d.patientId === 1002);
    const u = new URL(second.url);
    expect(await (await app.request(u.pathname + u.search)).text()).toContain('Второй Пациент');
    const pays = (await call('GET', '/patient/payments?branchId=2', undefined, token)).json.data;
    expect(pays.every((p: any) => typeof p.patientId === 'number')).toBe(true);
  });

  it('документы: свой чек (live) и образцы клиники по подписанной ссылке (local)', async () => {
    const { call, token, app } = await owner() as any;
    const r = await call('GET', '/patient/documents?branchId=2', undefined, token);
    const docs = r.json.data;
    expect(docs.filter((d: any) => d.kind === 'receipt').map((d: any) => d.url)).toEqual(['https://consumer.oofd.kz?i=1']);
    const consent = docs.find((d: any) => d.kind === 'consent');
    expect(consent).toMatchObject({ source: 'local', branchId: 2 });
    const path = new URL(consent.url).pathname + new URL(consent.url).search;
    const ok = await app.request(path);
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain('Согласие на обработку персональных данных');
    expect(html).toContain('Образец документа');
    // В ссылке нет внутренних номеров пациента, клиники и сессии — только случайный токен.
    const tok = new URL(consent.url).searchParams.get('t')!;
    expect(tok).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
    expect(Buffer.from(tok, 'base64url').toString('latin1')).not.toMatch(/patient|tenant|sid/);
    // Подделанная и просроченная ссылки не открываются.
    expect((await app.request(path.replace(/t=[^&]+/, 't=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))).status).toBe(404);
    expect((await app.request(path.replace(/t=[^&]+/, 't=eyJ0IjoiZG9jIn0'))).status).toBe(404);
    clock += 16 * 60_000;
    expect((await app.request(path)).status).toBe(404);
  });

  it('бонусы — имитация от оплат, возврат списывает', async () => {
    const { call, token } = await owner();
    const r = await call('GET', '/patient/bonuses', undefined, token);
    expect(r.json.meta.source).toBe('mock');
    expect(r.json.data).toHaveLength(1);
    expect(r.json.data[0]).toMatchObject({ tenantId: 'md', branchId: 2, balance: 240 - 60, source: 'mock' });
  });

  it('оплата — имитация: своя запись, повтор не платит дважды, в MyDoc ничего не пишется', async () => {
    const { call, token } = await owner();
    const r = await call('POST', '/patient/payments/checkout', { appointmentId: 501 }, token);
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ status: 'paid', amount: 8000, source: 'mock' });
    expect((await call('POST', '/patient/payments/checkout', { appointmentId: 501 }, token)).json.data.status).toBe('already_paid');
    // Уже оплачено в клинике (8000 оплата − 2000 возврат, стоимость в записи не указана).
    expect((await call('POST', '/patient/payments/checkout', { appointmentId: 502 }, token)).json.data.status).toBe('already_paid');
    // Имитация видна в истории платежей с меткой «Имитация».
    const hist = (await call('GET', '/patient/payments', undefined, token)).json.data;
    expect(hist.find((p: any) => p.appointmentId === 501)).toMatchObject({ source: 'mock', amount: 8000, kind: 'income' });
    // Чужая запись — как несуществующая.
    expect((await call('POST', '/patient/payments/checkout', { appointmentId: 900 }, token)).status).toBe(404);
    expect(writes).toEqual([]);
  });

  it('оплата — частичная оплата в клинике: доплачивается остаток; одновременные нажатия платят один раз', async () => {
    const pays = REF.journalpayments as any[];
    pays.push({ id: 805, parent_id: 0, operation_type: 'income', record_id: 501, client_id: 1001, money: '3000.00', status: 1, date: DAY_TS - 86400, branch_id: 2 });
    try {
      const { call, token } = await owner();
      const [a, b] = await Promise.all([1, 2].map(() => call('POST', '/patient/payments/checkout', { appointmentId: 501 }, token)));
      expect([a.json.data.status, b.json.data.status].sort()).toEqual(['already_paid', 'paid']);
      expect([a, b].find((x) => x.json.data.status === 'paid')!.json.data.amount).toBe(5000);
    } finally {
      pays.pop();
    }
  });

  it('бонусы: сумма истории равна балансу, даже если возврат больше начисленного', async () => {
    const pays = REF.journalpayments as any[];
    pays.push({ id: 806, parent_id: 0, operation_type: 'refund', record_id: 501, client_id: 1001, money: '20000.00', status: 1, date: DAY_TS - 3600, branch_id: 2 });
    try {
      const { call, token } = await owner();
      const acc = (await call('GET', '/patient/bonuses', undefined, token)).json.data[0];
      expect(acc.balance).toBe(0);
      expect(acc.history.reduce((s: number, h: any) => s + h.amount, 0)).toBe(acc.balance);
    } finally {
      pays.pop();
    }
  });

  it('ссылка на документ не открывается после выхода', async () => {
    const { call, token, app } = (await owner()) as any;
    const consent = (await call('GET', '/patient/documents', undefined, token)).json.data.find((d: any) => d.kind === 'consent');
    const path = new URL(consent.url).pathname + new URL(consent.url).search;
    expect((await app.request(path)).status).toBe(200);
    await call('POST', '/auth/logout', undefined, token);
    expect((await app.request(path)).status).toBe(404);
  });

  it('отмена не всплывает снова после правки записи', async () => {
    const { call, token } = await owner();
    await call('DELETE', '/patient/appointments/501', undefined, token);
    const first = (await call('GET', '/patient/notifications', undefined, token)).json.data.find((x: any) => x.id === 'cancel:md:501');
    clock += 3 * 86400_000;
    // Администратор поправил отменённую запись: время изменения сдвинулось.
    journal.find((r) => r.id === 501)!.last_update_time = new Date(clock + 5 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
    const again = await call('POST', '/auth/login', { role: 'patient', phone: OWNER, password: 'demo-pass' });
    const later = (await call('GET', '/patient/notifications', undefined, again.json.data.accessToken)).json.data.find((x: any) => x.id === 'cancel:md:501');
    expect(later.createdAt).toBe(first.createdAt);
  });

  it('уведомления: нейтральный текст без медицинских сведений', async () => {
    const { call, token } = await owner();
    const r = await call('GET', '/patient/notifications', undefined, token);
    expect(r.status).toBe(200);
    const n = r.json.data.find((x: any) => x.id === 'remind:md:501');
    expect(n).toMatchObject({ kind: 'reminder', title: 'Напоминание о визите' });
    expect(n.body).toBe('Визит 05.01.2030 в 10:00, А.');
    for (const x of r.json.data) expect(`${x.title} ${x.body}`).not.toMatch(/терапевт|Приём терапевта|Врач Тестовый/);
    // Время уведомления не в будущем: отмена датируется моментом изменения записи, а не днём визита.
    for (const x of r.json.data) expect(Date.parse(x.createdAt)).toBeLessThanOrEqual(clock + 60_000);
    // Отмена: уведомление с моментом отмены, напоминание о визите пропадает.
    expect((await call('DELETE', '/patient/appointments/501', undefined, token)).status).toBe(200);
    const after = (await call('GET', '/patient/notifications', undefined, token)).json.data;
    expect(after.find((x: any) => x.id === 'remind:md:501')).toBeUndefined();
    expect(after.find((x: any) => x.id === 'cancel:md:501')).toMatchObject({ title: 'Запись отменена', createdAt: new Date(clock).toISOString() });
  });
});

describe('объединение одинаковых запросов к MyDoc не смешивает данные пользователей', () => {
  beforeEach(reset);

  it('два пациента и врач одновременно: каждый видит только своё, роли закрыты', async () => {
    patients.push({ id: 1999, branch_id: 2, fio: 'Другой Пациент', dob: '01.01.1990', sex: 2, phone: GUEST, iin: null, online_access: 1, last_update_time: '' });
    const ctx = makeApp({}, 3);
    const login = async (role: string, phone: string) => (await ctx.call('POST', '/auth/login', { role, phone, password: 'demo-pass' })).json.data.accessToken as string;
    const [owner, other, doctor] = await Promise.all([login('patient', OWNER), login('patient', GUEST), login('doctor', DOCTOR)]);
    expect(owner && other && doctor).toBeTruthy();
    // По несколько одновременных запросов от каждого: одинаковые адреса MyDoc объединяются, разные — нет.
    const rounds = await Promise.all([
      ...[1, 2, 3].map(() => ctx.call('GET', '/patient/appointments', undefined, owner)),
      ...[1, 2, 3].map(() => ctx.call('GET', '/patient/appointments', undefined, other)),
      ctx.call('GET', '/patient/appointments', undefined, doctor),
      ctx.call('GET', '/doctor/branches', undefined, owner),
    ]);
    const ids = (r: { json: any }) => JSON.stringify(r.json).match(/"id":\s*"?(?:mydoc:)?(\d{3})"?/g)?.map((x) => x.replace(/\D/g, '')) ?? [];
    for (const r of rounds.slice(0, 3)) {
      expect(r.status).toBe(200);
      expect(ids(r)).toContain('501');
      expect(ids(r)).not.toContain('900');
    }
    for (const r of rounds.slice(3, 6)) {
      expect(r.status).toBe(200);
      expect(ids(r)).toContain('900');
      expect(ids(r)).not.toContain('501');
      expect(ids(r)).not.toContain('502');
    }
    expect([401, 403]).toContain(rounds[6].status);
    expect([401, 403]).toContain(rounds[7].status);
  });
});
