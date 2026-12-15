import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Код подтверждения в тестах фиксирован: так проверяется вход по коду для обычного (не тестового) номера. */
const FIXED_CODE = '918273';
vi.mock('../src/core/crypto.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/core/crypto.ts')>()), randomDigits: () => FIXED_CODE }));
import { createApp } from '../src/app.ts';
import { assertCareRelation, assertFinanceAccess, assertOwnPayment, ownPatientRecord, ownPatientRecords } from '../src/core/access.ts';
import { hashPassword } from '../src/core/crypto.ts';
import type { SessionRecord } from '../src/core/session.ts';
import { Store } from '../src/core/store.ts';
import { TENANTS, TenantRegistry } from '../src/core/tenants.ts';
import { MyDocClient } from '../src/mydoc/client.ts';

// Синтетические данные. Телефоны и ИИН выдуманы.
const PATIENT_PHONE = '77000000001';
const DOCTOR_PHONE = '77000000002';
const BOTH_PHONE = '77000000003';
/** Пациент клиники, которого нет в списке тестовых аккаунтов демо-стенда. */
const OTHER_PHONE = '77000000004';
const GUEST_PHONE = '77000000055';
/** Врач не из списка тестовых аккаунтов. */
const PLAIN_DOCTOR_PHONE = '77000000006';
const DEMO_PHONES = [PATIENT_PHONE, DOCTOR_PHONE, BOTH_PHONE, GUEST_PHONE].join(',');

const DATA: Record<string, unknown> = {
  branches: [{ id: 2, name: 'Филиал А', short_name: 'А', director: '', bin: '' }, { id: 19, name: 'Филиал Б', short_name: 'Б', director: '', bin: '0' }],
  users: [
    { id: 437, fullname: 'Врач Тестовый', username: DOCTOR_PHONE },
    { id: 438, fullname: 'Врач-Пациент', username: BOTH_PHONE },
    { id: 366, fullname: 'Администратор', username: '77000000009' },
    { id: 440, fullname: 'Врач Обычный', username: PLAIN_DOCTOR_PHONE },
  ],
  userpositions: [
    { id: 1, user_id: 437, pos_id: 5, branch_id: 2 },
    { id: 3, user_id: 438, pos_id: 5, branch_id: 2 },
    { id: 4, user_id: 366, pos_id: 6, branch_id: 2 },
    { id: 5, user_id: 440, pos_id: 5, branch_id: 2 },
  ],
  positions: [{ id: 5, branch_id: 2, name: 'Врач УЗИ' }, { id: 6, branch_id: 2, name: 'Администратор' }],
};
const PATIENTS = [
  { id: 1001, branch_id: 2, fio: 'Пациентова Анна', dob: '01.02.1990', sex: 0, phone: PATIENT_PHONE, iin: '123456789012', online_access: 1, last_update_time: '' },
  { id: 1002, branch_id: 2, fio: 'Врач-Пациент', dob: '01.02.1980', sex: 1, phone: BOTH_PHONE, iin: null, online_access: 1, last_update_time: '' },
  { id: 1003, branch_id: 19, fio: 'Другой Пациент', dob: '03.04.1985', sex: 1, phone: OTHER_PHONE, iin: '987654321098', online_access: 1, last_update_time: '' },
];
const J = { dateadd: 0, day: 0, timefrom: 36000, timeto: 37800, comment: null, status: 1, last_update_time: '' };
/** Записи: 1001 — к врачу 437 в филиале 2; 1003 — к врачу 438 в филиале 19; отменённая запись 1002 к врачу 437. */
const JOURNAL = [
  { id: 1, patient_id: 1001, master_id: 437, branch_id: 2, rec_status: 1, ...J },
  { id: 2, patient_id: 1003, master_id: 438, branch_id: 19, rec_status: 1, ...J },
  { id: 3, patient_id: 1002, master_id: 437, branch_id: 2, rec_status: 0, ...J },
];
/** Имитация MyDoc, который проигнорировал фильтр и вернул всё подряд. */
let ignoreJournalFilter = false;
/** Медленный MyDoc: запросы идут с задержкой, как в жизни, — так проявляются гонки. */
let slowFetch = false;

function fakeFetch(): typeof fetch {
  return async (input) => {
    if (slowFetch) await new Promise((r) => setTimeout(r, 5));
    const url = new URL(String(input));
    const path = url.pathname.replace('/api/', '');
    let data: unknown = DATA[path] ?? [];
    if (path === 'patients') data = PATIENTS.filter((p) => p.phone === url.searchParams.get('phone'));
    if (path === 'journal') {
      const q = url.searchParams;
      data = ignoreJournalFilter
        ? JOURNAL
        : JOURNAL.filter((r) => (!q.get('patient_id') || String(r.patient_id) === q.get('patient_id')) && (!q.get('master_id') || String(r.master_id) === q.get('master_id')));
    }
    // График: врач 437 принимает ещё и в филиале 19, хотя должность у него только в филиале 2.
    if (path === 'worktime') data = url.searchParams.get('doc_id') === '437' ? [{ branch_id: 2 }, { branch_id: 19 }] : [];
    return new Response(JSON.stringify({ IsSuccess: true, Error: null, Data: data }), { status: 200 });
  };
}

let clock = Date.UTC(2030, 0, 1);
function makeApp(env: Record<string, string> = {}) {
  const registry = new TenantRegistry({ MYDOC_TOKEN_MD: 'test' }, TENANTS, () => new MyDocClient({ token: 'test', minIntervalMs: 0, fetchImpl: fakeFetch() }));
  const store = new Store();
  const app = createApp({ SESSION_SECRET: 'x'.repeat(32), DEMO_MODE: '1', DEMO_PASSWORD: 'demo-pass', DEMO_PHONES, ...env }, { registry, store, now: () => clock });
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await app.request(`/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { app, store, call, registry };
}

beforeEach(() => {
  clock = Date.UTC(2030, 0, 1);
  ignoreJournalFilter = false;
});

describe('вход по паролю', () => {
  it('пациент входит демо-паролем и видит только маскированные данные', async () => {
    const { call } = makeApp();
    const login = await call('POST', '/auth/login', { role: 'patient', phone: '+7 700 000 00 01', password: 'demo-pass' });
    expect(login.status).toBe(200);
    expect(login.json.data.roles).toEqual(['patient']);
    const me = await call('GET', '/me', undefined, login.json.data.accessToken);
    expect(me.json.data.patient).toMatchObject({ fullName: 'Пациентова Анна', iinMasked: '12********12', birthDate: '1990-02-01', sex: 'female' });
    expect(JSON.stringify(me.json)).not.toContain('123456789012');
    expect(JSON.stringify(me.json)).not.toContain(PATIENT_PHONE);
  });

  it('филиалы врача — по должности; график показан отдельно и прав не даёт', async () => {
    const { call } = makeApp();
    const login = await call('POST', '/auth/login', { role: 'doctor', phone: DOCTOR_PHONE, password: 'demo-pass' });
    const me = await call('GET', '/me', undefined, login.json.data.accessToken);
    expect(me.json.data.doctor).toMatchObject({ userId: 437, positions: ['Врач УЗИ'] });
    expect(me.json.data.doctor.branches.map((b: any) => b.branchId)).toEqual([2]);
    expect(me.json.data.doctor.scheduleBranches.map((b: any) => b.branchId)).toEqual([2, 19]);
    expect(me.json.data.patient).toBeUndefined();
  });

  it('неизвестный номер и неверный пароль дают одинаковый ответ', async () => {
    const { call } = makeApp();
    const a = await call('POST', '/auth/login', { role: 'patient', phone: '77000000077', password: 'demo-pass' });
    const b = await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'wrong' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.json.error.message).toBe(b.json.error.message);
  });

  it('администратор без должности не входит как врач', async () => {
    const { call } = makeApp();
    const r = await call('POST', '/auth/login', { role: 'doctor', phone: '77000000009', password: 'demo-pass' });
    expect(r.status).toBe(401);
  });

  it('без демо-режима общий пароль не работает, а собственный — работает', async () => {
    const { call, store } = makeApp({ DEMO_MODE: '0' });
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' })).status).toBe(401);
    store.set('credentials', `patient:${PATIENT_PHONE}`, { phone: PATIENT_PHONE, role: 'patient', hash: await hashPassword('own-pass'), updatedAt: 0 });
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'own-pass' })).status).toBe(200);
  });

  it('после 5 ошибок номер блокируется на 5 минут', async () => {
    const { call, store } = makeApp();
    store.set('credentials', `patient:${OTHER_PHONE}`, { phone: OTHER_PHONE, role: 'patient', hash: await hashPassword('own-pass-1'), updatedAt: 0 });
    for (let i = 0; i < 5; i++) await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'bad' });
    const locked = await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'own-pass-1' });
    expect(locked.status).toBe(429);
    clock += 5 * 60_000 + 1;
    expect((await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'own-pass-1' })).status).toBe(200);
  });

  it('чужие неудачные попытки не блокируют экспертам вход в тестовый аккаунт с демо-паролем', async () => {
    const { call } = makeApp();
    for (let i = 0; i < 12; i++) await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'bad' });
    // Перебор по-прежнему блокируется…
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'bad-again' })).status).toBe(429);
    // …а верный демо-пароль проходит (кнопка демо-входа блокировку не проверяет вовсе).
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' })).status).toBe(200);
  });
});

describe('свой пароль', () => {
  /** Обычный номер (не тестовый): код никуда не уходит, в тесте его подставляет подменённый генератор. */
  async function otpLogin(call: ReturnType<typeof makeApp>['call'], phone: string, role = 'patient') {
    const otp = await call('POST', '/auth/otp', { phone, role });
    expect(otp.json.data.demoCode).toBeUndefined();
    return (await call('POST', '/auth/otp/verify', { otpId: otp.json.data.otpId, code: FIXED_CODE })).json.data;
  }

  it('после входа по коду пациент задаёт пароль и входит им, остальные сессии закрываются', async () => {
    const { call } = makeApp();
    const other = await otpLogin(call, OTHER_PHONE);
    const s = await otpLogin(call, OTHER_PHONE);
    expect((await call('GET', '/me', undefined, s.accessToken)).json.data.auth.hasPassword).toBe(false);
    for (const [bad, msg] of [['short1', '8 символов'], ['onlyletters', 'и цифры'], ['a0000004x', 'номер телефона']] as const) {
      const r = await call('POST', '/auth/password', { newPassword: bad }, s.accessToken);
      expect(r.status).toBe(400);
      expect(r.json.error.message).toContain(msg);
    }
    expect((await call('POST', '/auth/password', { newPassword: 'Sunny-day-42' }, s.accessToken)).status).toBe(200);
    expect((await call('GET', '/me', undefined, s.accessToken)).json.data.auth.hasPassword).toBe(true);
    expect((await call('GET', '/me', undefined, other.accessToken)).status).toBe(401);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'Sunny-day-42' })).status).toBe(200);
  });

  it('без свежего входа по коду нужен текущий пароль; пароль врача не открывает пациента', async () => {
    const { call } = makeApp();
    const s = await otpLogin(call, PLAIN_DOCTOR_PHONE, 'doctor');
    expect((await call('POST', '/auth/password', { newPassword: 'Doctor-pass-1' }, s.accessToken)).status).toBe(200);
    clock += 16 * 60_000;
    const login = await call('POST', '/auth/login', { role: 'doctor', phone: PLAIN_DOCTOR_PHONE, password: 'Doctor-pass-1' });
    expect(login.status).toBe(200);
    const t = login.json.data.accessToken;
    expect((await call('POST', '/auth/password', { newPassword: 'Doctor-pass-2' }, t)).status).toBe(400);
    expect((await call('POST', '/auth/password', { newPassword: 'Doctor-pass-2', currentPassword: 'wrong-pass-1' }, t)).status).toBe(400);
    expect((await call('POST', '/auth/password', { newPassword: 'Doctor-pass-2', currentPassword: 'Doctor-pass-1' }, t)).status).toBe(200);
    expect((await call('POST', '/auth/login', { role: 'doctor', phone: PLAIN_DOCTOR_PHONE, password: 'Doctor-pass-1' })).status).toBe(401);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PLAIN_DOCTOR_PHONE, password: 'Doctor-pass-2' })).status).toBe(401);
  });

  it('тестовый аккаунт нельзя захватить: код из ответа не даёт задать пароль, чужие сессии живы', async () => {
    const { call } = makeApp({ DEMO_PATIENT_PHONE: PATIENT_PHONE });
    const expert = await call('POST', '/auth/demo', { role: 'patient' });
    const otp = await call('POST', '/auth/otp', { phone: PATIENT_PHONE });
    const s = (await call('POST', '/auth/otp/verify', { otpId: otp.json.data.otpId, code: otp.json.data.demoCode })).json.data;
    expect((await call('POST', '/auth/password', { newPassword: 'Takeover-123' }, s.accessToken)).status).toBe(403);
    expect((await call('POST', '/auth/password', { newPassword: 'Takeover-123' }, expert.json.data.accessToken)).status).toBe(403);
    expect((await call('GET', '/me', undefined, expert.json.data.accessToken)).status).toBe(200);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' })).status).toBe(200);
  });

  it('DEMO_QUICK_LOGIN=0: кнопок быстрого входа нет, /auth/demo без случая Nexus закрыт, вход по паролю работает', async () => {
    const { call } = makeApp({ DEMO_PATIENT_PHONE: PATIENT_PHONE, DEMO_QUICK_LOGIN: '0' });
    const health = (await call('GET', '/health')).json.data;
    expect(health.demo).toMatchObject({ patientLogin: false, doctorLogin: false });
    expect((await call('POST', '/auth/demo', { role: 'patient' })).status).toBe(404);
    expect((await call('POST', '/auth/demo', { role: 'doctor' })).status).toBe(404);
    // Выдуманный id случая Nexus (формат верный, протокола нет) не открывает вход.
    expect((await call('POST', '/auth/demo', { role: 'patient', demoCase: 'local:demo-0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d' })).status).toBe(404);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' })).status).toBe(200);
    // По умолчанию быстрый вход включён — поведение тестового стенда не меняется без явного флага.
    const def = makeApp({ DEMO_PATIENT_PHONE: PATIENT_PHONE });
    expect((await def.call('GET', '/health')).json.data.demo.patientLogin).toBe(true);
    expect((await def.call('POST', '/auth/demo', { role: 'patient' })).status).toBe(200);
  });

  it('блокировку нельзя обойти одновременными попытками', async () => {
    slowFetch = true;
    try {
      const { call, store } = makeApp();
      store.set('credentials', `patient:${OTHER_PHONE}`, { phone: OTHER_PHONE, role: 'patient', hash: await hashPassword('Right-pass-1'), updatedAt: 0 });
      const burst = await Promise.all(Array.from({ length: 10 }, (_, i) => call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: `wrong-${i}-pass` })));
      expect(burst.filter((r) => r.status === 401)).toHaveLength(5);
      expect(burst.filter((r) => r.status === 429)).toHaveLength(5);
      expect((await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'Right-pass-1' })).status).toBe(429);
    } finally {
      slowFetch = false;
    }
  });
});

describe('вход по коду', () => {
  it('код даёт обе роли тому, кто и врач, и пациент; роль переключается', async () => {
    const { call } = makeApp();
    const otp = await call('POST', '/auth/otp', { role: 'doctor', phone: BOTH_PHONE, purpose: 'login' });
    expect(otp.json.meta.source).toBe('mock');
    const v = await call('POST', '/auth/otp/verify', { otpId: otp.json.data.otpId, code: otp.json.data.demoCode });
    expect(v.json.data.roles.sort()).toEqual(['doctor', 'patient']);
    expect(v.json.data.activeRole).toBe('doctor');
    const sw = await call('POST', '/auth/role', { role: 'patient' }, v.json.data.accessToken);
    expect(sw.json.data.activeRole).toBe('patient');
  });

  it('вход паролем врача не даёт роль пациента', async () => {
    const { call } = makeApp();
    const login = await call('POST', '/auth/login', { role: 'doctor', phone: BOTH_PHONE, password: 'demo-pass' });
    const sw = await call('POST', '/auth/role', { role: 'patient' }, login.json.data.accessToken);
    expect(sw.status).toBe(403);
  });

  it('код одноразовый, неверный код — максимум 5 попыток, без демо-режима код не раскрывается', async () => {
    const { call } = makeApp();
    const otp = await call('POST', '/auth/otp', { role: 'patient', phone: PATIENT_PHONE });
    for (let i = 0; i < 5; i++) expect((await call('POST', '/auth/otp/verify', { otpId: otp.json.data.otpId, code: '000000x' })).status).toBe(400);
    expect((await call('POST', '/auth/otp/verify', { otpId: otp.json.data.otpId, code: otp.json.data.demoCode })).status).toBe(429);

    const prod = makeApp({ DEMO_MODE: '0' });
    const o2 = await prod.call('POST', '/auth/otp', { role: 'patient', phone: PATIENT_PHONE });
    expect(o2.json.data.demoCode).toBeUndefined();
  });

  it('не больше 3 кодов на номер за 10 минут', async () => {
    const { call } = makeApp();
    for (let i = 0; i < 3; i++) expect((await call('POST', '/auth/otp', { phone: OTHER_PHONE })).status).toBe(200);
    expect((await call('POST', '/auth/otp', { phone: OTHER_PHONE })).status).toBe(429);
  });

  it('тестовый номер: несколько экспертов подряд получают код, лимит только от засорения', async () => {
    const { call } = makeApp();
    for (let i = 0; i < 10; i++) expect((await call('POST', '/auth/otp', { phone: PATIENT_PHONE })).status).toBe(200);
    for (let i = 10; i < 60; i++) await call('POST', '/auth/otp', { phone: PATIENT_PHONE });
    expect((await call('POST', '/auth/otp', { phone: PATIENT_PHONE })).status).toBe(429);
  });

  it('код для записи выдаёт билет даже новому человеку', async () => {
    const { call } = makeApp();
    const otp = await call('POST', '/auth/otp', { role: 'patient', phone: '77000000055', purpose: 'booking' });
    const v = await call('POST', '/auth/otp/verify', { otpId: otp.json.data.otpId, code: otp.json.data.demoCode });
    expect(typeof v.json.data.bookingTicket).toBe('string');
  });
});

describe('сессия', () => {
  it('access-токен истекает через 15 минут, refresh выдаёт новый', async () => {
    const { call } = makeApp();
    const login = await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' });
    clock += 16 * 60_000;
    expect((await call('GET', '/me', undefined, login.json.data.accessToken)).status).toBe(401);
    const r = await call('POST', '/auth/refresh', { refreshToken: login.json.data.refreshToken });
    expect(r.status).toBe(200);
    expect((await call('GET', '/me', undefined, r.json.data.accessToken)).status).toBe(200);
  });

  it('повторное использование старого refresh-токена закрывает сессию', async () => {
    const { call } = makeApp();
    const login = await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' });
    const r1 = await call('POST', '/auth/refresh', { refreshToken: login.json.data.refreshToken });
    expect((await call('POST', '/auth/refresh', { refreshToken: login.json.data.refreshToken })).status).toBe(401);
    expect((await call('POST', '/auth/refresh', { refreshToken: r1.json.data.refreshToken })).status).toBe(401);
  });

  it('поддельный токен и выход', async () => {
    const { call } = makeApp();
    expect((await call('GET', '/me', undefined, 'abc.def')).status).toBe(401);
    const login = await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' });
    expect((await call('POST', '/auth/logout', {}, login.json.data.accessToken)).status).toBe(200);
    expect((await call('GET', '/me', undefined, login.json.data.accessToken)).status).toBe(401);
  });
});

/** Сессия из хранилища шлюза после входа — для проверки политики доступа. */
async function loginAs(ctx: ReturnType<typeof makeApp>, role: 'patient' | 'doctor', phone: string) {
  const r = await ctx.call('POST', '/auth/login', { role, phone, password: 'demo-pass' });
  expect(r.status).toBe(200);
  const rec = ctx.store.values<SessionRecord>('sessions').find((x) => x.phone === phone && x.activeRole === role)!;
  return { token: r.json.data.accessToken as string, rec };
}

describe('демо-доступ только для тестовых аккаунтов', () => {
  it('демо-пароль не открывает пациента клиники, которого нет в списке', async () => {
    const { call } = makeApp();
    const r = await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'demo-pass' });
    expect(r.status).toBe(401);
    expect(r.json.error.message).toBe('Неверный телефон или пароль.');
  });

  it('код в ответе — только тестовым номерам; остальным код не раскрывается', async () => {
    const { call } = makeApp();
    expect((await call('POST', '/auth/otp', { phone: PATIENT_PHONE })).json.data.demoCode).toMatch(/^\d{6}$/);
    const other = await call('POST', '/auth/otp', { phone: OTHER_PHONE });
    expect(other.status).toBe(200);
    expect(other.json.data.demoCode).toBeUndefined();
    const guest = await call('POST', '/auth/otp', { phone: '77000000066', purpose: 'booking' });
    expect(guest.json.data.demoCode).toBeUndefined();
  });

  it('пустой DEMO_PHONES выключает демо-доступ полностью', async () => {
    const { call } = makeApp({ DEMO_PHONES: '' });
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' })).status).toBe(401);
    expect((await call('POST', '/auth/otp', { phone: PATIENT_PHONE })).json.data.demoCode).toBeUndefined();
  });

  it('короткий демо-пароль не включается', async () => {
    const { call } = makeApp({ DEMO_PASSWORD: '1234' });
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: '1234' })).status).toBe(401);
  });

  it('если у тестового аккаунта есть свой пароль, демо-пароль для него больше не работает', async () => {
    const { call, store } = makeApp();
    store.set('credentials', `patient:${PATIENT_PHONE}`, { phone: PATIENT_PHONE, role: 'patient', hash: await hashPassword('own-pass-123'), updatedAt: 0 });
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' })).status).toBe(401);
    const own = await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'own-pass-123' });
    const me = await call('GET', '/me', undefined, own.json.data.accessToken);
    expect(me.json.data.auth).toEqual({ provider: 'gateway', method: 'password', demo: false, hasPassword: true });
  });

  it('вход демо-паролем помечен как демо; вход — локальный, профиль — из MyDoc', async () => {
    const ctx = makeApp();
    const { token } = await loginAs(ctx, 'patient', PATIENT_PHONE);
    const me = await ctx.call('GET', '/me', undefined, token);
    expect(me.json.meta.source).toBe('live');
    expect(me.json.data.auth).toEqual({ provider: 'gateway', method: 'password', demo: true, hasPassword: false });
    expect((await ctx.call('GET', '/health')).json.data.auth).toBe('gateway-local');
  });

  it('демо-режим не запускается в боевом окружении', () => {
    expect(() => makeApp({ GATEWAY_ENV: 'production' })).toThrow(/DEMO_MODE/);
    expect(() => makeApp({ GATEWAY_ENV: 'production', DEMO_MODE: '0' })).not.toThrow();
  });
});

describe('доступ к чужим данным', () => {
  it('пациент открывает только свою карточку; чужая и несуществующая — одинаковый 404', async () => {
    const ctx = makeApp();
    const { rec } = await loginAs(ctx, 'patient', PATIENT_PHONE);
    expect(ownPatientRecord(rec, 'md', 1001).patientId).toBe(1001);
    for (const id of [1003, 999999]) expect(() => ownPatientRecord(rec, 'md', id)).toThrow('Карточка не найдена.');
    expect(() => ownPatientRecord(rec, 'other-tenant', 1001)).toThrow('Карточка не найдена.');
    // Фильтр по филиалу сужает выбор, но не добавляет чужие карточки.
    expect(ownPatientRecords(rec, { branchId: 19 })).toEqual([]);
  });

  it('врач не открывает данные пациента в роли пациента и наоборот', async () => {
    const ctx = makeApp();
    const doc = await loginAs(ctx, 'doctor', DOCTOR_PHONE);
    expect(() => ownPatientRecords(doc.rec)).toThrow(/роль пациента/);
    const pat = await loginAs(ctx, 'patient', PATIENT_PHONE);
    await expect(assertCareRelation(ctx.registry, pat.rec, 'md', 1001)).rejects.toThrow(/роль врача/);
  });

  it('врач видит пациента только при записи к нему: график филиала доступа не даёт', async () => {
    const ctx = makeApp();
    const { rec } = await loginAs(ctx, 'doctor', DOCTOR_PHONE); // врач 437, график и в филиале 19
    const rel = await assertCareRelation(ctx.registry, rec, 'md', 1001);
    expect(rel.appointments.map((a) => a.id)).toEqual([1]);
    // Пациент филиала 19 записан к другому врачу: график 437 в филиале 19 доступа не даёт.
    await expect(assertCareRelation(ctx.registry, rec, 'md', 1003)).rejects.toThrow('Карточка не найдена.');
    // Отменённая запись связью не считается.
    await expect(assertCareRelation(ctx.registry, rec, 'md', 1002)).rejects.toThrow('Карточка не найдена.');
    // Мусорный id.
    await expect(assertCareRelation(ctx.registry, rec, 'md', Number.NaN)).rejects.toThrow('Карточка не найдена.');
  });

  it('если MyDoc проигнорирует фильтр, шлюз всё равно не откроет чужую карточку', async () => {
    const ctx = makeApp();
    ignoreJournalFilter = true;
    const { rec } = await loginAs(ctx, 'doctor', DOCTOR_PHONE);
    await expect(assertCareRelation(ctx.registry, rec, 'md', 1003)).rejects.toThrow('Карточка не найдена.');
  });

  it('платежи: врачу — нет; пациенту — только по своим карточкам', async () => {
    const ctx = makeApp();
    const doc = await loginAs(ctx, 'doctor', DOCTOR_PHONE);
    expect(() => assertFinanceAccess(doc.rec)).toThrow(/только пациенту/);
    const pat = await loginAs(ctx, 'patient', PATIENT_PHONE);
    expect(assertFinanceAccess(pat.rec).map((p) => p.patientId)).toEqual([1001]);
    expect(assertOwnPayment(pat.rec, 'md', { client_id: 1001 }).patientId).toBe(1001);
    expect(() => assertOwnPayment(pat.rec, 'md', { client_id: 1003 })).toThrow('Карточка не найдена.');
  });

  it('токен одного шлюза не принимается шлюзом с другим секретом', async () => {
    const a = makeApp();
    const { token } = await loginAs(a, 'patient', PATIENT_PHONE);
    const b = makeApp({ SESSION_SECRET: 'y'.repeat(32) });
    expect((await b.call('GET', '/me', undefined, token)).status).toBe(401);
  });

  it('роль, которой нет в сессии, не включается', async () => {
    const ctx = makeApp();
    const { token } = await loginAs(ctx, 'patient', PATIENT_PHONE);
    expect((await ctx.call('POST', '/auth/role', { role: 'doctor' }, token)).status).toBe(403);
  });
});

describe('публичный шлюз', () => {
  it('защитные заголовки и запрет кэширования', async () => {
    const { app } = makeApp();
    const res = await app.request('/v1/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('CORS выключен, пока адреса не перечислены явно', async () => {
    const closed = makeApp();
    const r1 = await closed.app.request('/v1/health', { headers: { Origin: 'https://evil.example' } });
    expect(r1.headers.get('access-control-allow-origin')).toBeNull();
    const open = makeApp({ CORS_ORIGINS: 'http://localhost:8081' });
    const r2 = await open.app.request('/v1/health', { headers: { Origin: 'https://evil.example' } });
    expect(r2.headers.get('access-control-allow-origin')).not.toBe('https://evil.example');
    const r3 = await open.app.request('/v1/health', { headers: { Origin: 'http://localhost:8081' } });
    expect(r3.headers.get('access-control-allow-origin')).toBe('http://localhost:8081');
  });

  it('слишком большой запрос отклоняется', async () => {
    const { app } = makeApp();
    const res = await app.request('/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'x'.repeat(300_000) }) });
    expect(res.status).toBe(413);
  });

  it('частые запросы к входу с одного адреса ограничены', async () => {
    const { call } = makeApp({ AUTH_RATE_LIMIT_PER_MIN: '5' });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await call('POST', '/auth/login', { role: 'patient', phone: `7700000010${i}`, password: 'x' })).status);
    expect(codes.slice(0, 5).every((x) => x === 401)).toBe(true);
    expect(codes[5]).toBe(429);
    clock += 60_001;
    expect((await call('POST', '/auth/login', { role: 'patient', phone: PATIENT_PHONE, password: 'demo-pass' })).status).toBe(200);
  });

  it('ошибки не раскрывают внутренности', async () => {
    const { call } = makeApp();
    const r = await call('GET', '/nope');
    expect(r.status).toBe(404);
    expect(Object.keys(r.json)).toEqual(['error']);
    expect(JSON.stringify(r.json)).not.toMatch(/stack|at \w+ \(/);
  });
});

describe('учётные записи заказчика (PRESET_ACCOUNTS)', () => {
  // Синтетика: номер обычного пациента клиники (не из DEMO_PHONES) и обычного врача, пароли выдуманы.
  const presets = async () =>
    JSON.stringify([
      { role: 'patient', phone: '+7 700 000 00 04', hash: await hashPassword('Cust0mer-p') },
      { role: 'doctor', phone: PLAIN_DOCTOR_PHONE, hash: await hashPassword('Cust0mer-d') },
    ]);

  it('пациент и врач входят паролем заказчика, роль — только та, под которой вошли', async () => {
    const { call } = makeApp({ PRESET_ACCOUNTS: await presets() });
    const p = await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'Cust0mer-p' });
    expect(p.status).toBe(200);
    expect(p.json.data.roles).toEqual(['patient']);
    const me = await call('GET', '/me', undefined, p.json.data.accessToken);
    expect(me.json.data.auth).toMatchObject({ method: 'password', demo: false, sharedAccount: true, hasPassword: true });
    const d = await call('POST', '/auth/login', { role: 'doctor', phone: PLAIN_DOCTOR_PHONE, password: 'Cust0mer-d' });
    expect(d.status).toBe(200);
    expect(d.json.data.roles).toEqual(['doctor']);
    // Пароль пациента не открывает роль врача и наоборот.
    expect((await call('POST', '/auth/login', { role: 'doctor', phone: PLAIN_DOCTOR_PHONE, password: 'Cust0mer-p' })).status).toBe(401);
  });

  it('неверный пароль — 401; чужие опечатки не закрывают вход с верным паролем', async () => {
    const { call } = makeApp({ PRESET_ACCOUNTS: await presets() });
    for (let i = 0; i < 5; i++) expect((await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'nope-1234' })).status).toBe(401);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'nope-1234' })).status).toBe(429);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'Cust0mer-p' })).status).toBe(200);
  });

  it('пароль общего аккаунта не меняется, демо-пароль к нему не подходит', async () => {
    const { call } = makeApp({ PRESET_ACCOUNTS: await presets() });
    const p = await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'Cust0mer-p' });
    const ch = await call('POST', '/auth/password', { currentPassword: 'Cust0mer-p', newPassword: 'Another-pass-9' }, p.json.data.accessToken);
    expect(ch.status).toBe(403);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'Cust0mer-p' })).status).toBe(200);
    expect((await call('POST', '/auth/login', { role: 'patient', phone: OTHER_PHONE, password: 'demo-pass' })).status).toBe(401);
  });

  it('битый секрет и боевой стенд не включают аккаунты', async () => {
    const { parsePresetAccounts } = await import('../src/app.ts');
    expect(parsePresetAccounts('не json', true).size).toBe(0);
    expect(parsePresetAccounts(JSON.stringify([{ role: 'admin', phone: OTHER_PHONE, hash: 'pbkdf2$a$b' }, { role: 'patient', phone: '123', hash: 'pbkdf2$a$b' }, { role: 'patient', phone: OTHER_PHONE, hash: 'plain' }]), true).size).toBe(0);
    expect(parsePresetAccounts(await presets(), false).size).toBe(0);
    expect(parsePresetAccounts(await presets(), true).size).toBe(2);
  });
});
