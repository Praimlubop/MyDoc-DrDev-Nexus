#!/usr/bin/env node
/**
 * Проверка развёрнутого шлюза снаружи: HTTPS, роли, изоляция, сессии, параллельные запросы, лимит MyDoc, ошибки.
 * Только чтение со стенда MyDoc и демо-вход (DEMO_MODE на тестовом подписчике). Токены не печатает.
 *
 *   node scripts/cloud-check.mjs https://mydoc-care-gateway.<account>.workers.dev
 *   node scripts/cloud-check.mjs <url> --save-session   # сохранить refresh-токен в scratch-файл для проверки после деплоя
 *   node scripts/cloud-check.mjs <url> --check-session  # проверить, что сессия пережила повторный деплой
 *   --min-interval 700  # интервал очереди к MyDoc на этом шлюзе (по умолчанию 2000)
 */
import { readFileSync, writeFileSync, rmSync } from 'node:fs';

const BASE = (process.argv[2] ?? '').replace(/\/$/, '');
if (!/^https:\/\//.test(BASE)) {
  console.error('Укажите https-адрес шлюза.');
  process.exit(2);
}
const iArg = process.argv.indexOf('--min-interval');
const MIN_INTERVAL = iArg > 0 ? Number(process.argv[iArg + 1]) : 2000;
const SESSION_FILE = process.env.CLOUD_CHECK_SESSION_FILE ?? '/tmp/mydoc-cloud-check-session.json';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};
async function call(method, path, { token, body, headers = {} } = {}) {
  const t0 = performance.now();
  const res = await fetch(`${BASE}/v1${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const ms = Math.round(performance.now() - t0);
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json, ms, headers: res.headers };
}
const day = (offset = 0) => new Date(Date.now() + 5 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);

if (process.argv.includes('--check-session')) {
  const saved = JSON.parse(readFileSync(SESSION_FILE, 'utf8'));
  const me = await call('GET', '/me', { token: saved.accessToken });
  check('сессия пережила повторный деплой (access)', me.status === 200, `HTTP ${me.status}`);
  const r = await call('POST', '/auth/refresh', { body: { refreshToken: saved.refreshToken } });
  check('refresh-токен работает после деплоя', r.status === 200, `HTTP ${r.status}`);
  rmSync(SESSION_FILE, { force: true });
  process.exit(results.every((x) => x.ok) ? 0 : 1);
}

// 1. Доступность и заголовки
const h = await call('GET', '/health');
check('HTTPS /v1/health', h.status === 200 && h.json?.data?.ok === true, `${h.ms} мс`);
check('заголовки безопасности', !!h.headers.get('x-content-type-options') && h.headers.get('cache-control') === 'no-store');
check('нет CORS для чужого Origin', (await fetch(`${BASE}/v1/health`, { headers: { Origin: 'https://evil.example' } })).headers.get('access-control-allow-origin') === null);

// 2. Публичные маршруты (живые данные стенда)
const clinics = await call('GET', '/clinics');
check('клиники из MyDoc', clinics.status === 200 && clinics.json?.data?.length > 0 && clinics.json?.meta?.source === 'live', `${clinics.ms} мс`);
const branch = clinics.json?.data?.[0]?.branchId;
const svc = await call('GET', `/clinics/${branch}/services`);
check('прайс филиала', svc.status === 200 && svc.json?.data?.services?.length > 0, `${svc.ms} мс`);
check('несуществующий филиал — 404', (await call('GET', '/clinics/999999/services')).status === 404);

// 3. Вход обеих ролей
const pat = await call('POST', '/auth/demo', { body: { role: 'patient' } });
const doc = await call('POST', '/auth/demo', { body: { role: 'doctor' } });
check('демо-вход пациента', pat.status === 200 && !!pat.json?.data?.accessToken, `${pat.ms} мс`);
check('демо-вход врача', doc.status === 200 && !!doc.json?.data?.accessToken, `${doc.ms} мс`);
const P = pat.json?.data?.accessToken;
const D = doc.json?.data?.accessToken;

// 4. Права и изоляция
check('без токена — 401', (await call('GET', '/me')).status === 401);
check('поддельный токен — 401', (await call('GET', '/me', { token: 'x.y.z' })).status === 401);
check('пациент не видит кабинет врача', [401, 403].includes((await call('GET', `/doctor/schedule?branchId=${branch}&day=${day()}`, { token: P })).status));
check('врач не видит записи пациента', [401, 403].includes((await call('GET', '/patient/appointments', { token: D })).status));
check('чужой протокол — 404', (await call('GET', '/patient/protocols/mydoc:1', { token: P })).status === 404);
check('чужой пациент у врача — 404', (await call('GET', `/doctor/patients/1?branchId=${branch}`, { token: D })).status === 404);
check('чужой филиал у врача — 404/403', [403, 404].includes((await call('GET', `/doctor/schedule?branchId=999999&day=${day()}`, { token: D })).status));
check('врачу не отдаются финансы', ![200].includes((await call('GET', `/clinic/metrics?branchId=${branch}`, { token: D })).status) || !JSON.stringify((await call('GET', `/clinic/metrics?branchId=${branch}`, { token: D })).json).includes('₸'));

// 5. Маршруты ролей
for (const [name, path, token] of [
  ['пациент: записи', '/patient/appointments', P],
  ['пациент: протоколы', '/patient/protocols', P],
  ['пациент: шаги плана', '/patient/care-steps', P],
  ['пациент: платежи', '/patient/payments', P],
  ['пациент: документы', '/patient/documents', P],
  ['пациент: бонусы (имитация)', '/patient/bonuses', P],
  ['пациент: уведомления', '/patient/notifications', P],
  ['врач: филиалы', '/doctor/branches', D],
  ['врач: расписание', `/doctor/schedule?branchId=${branch}&day=${day()}`, D],
  ['врач: шаблоны', `/doctor/templates?branchId=${branch}`, D],
  ['врач: пропущенные шаги', `/doctor/care-gaps?branchId=${branch}`, D],
]) {
  const r = await call('GET', path, { token });
  check(name, r.status === 200, `HTTP ${r.status}, ${r.ms} мс`);
}

// 5а. Документ по подписанной ссылке открывается без токена; врачу финансы пациента не отдаются
{
  const docs = await call('GET', '/patient/documents', { token: P });
  const consent = docs.json?.data?.find((d) => d.kind === 'consent');
  const page = consent ? await fetch(consent.url) : null;
  check('документ по ссылке', !!page && page.status === 200 && (await page.text()).includes('Образец документа'), page ? `HTTP ${page.status}` : 'нет ссылки');
  check('поддельная ссылка на документ — 404', (await fetch(`${BASE}/v1/files/document?t=x.y`)).status === 404);
  check('тестовому аккаунту нельзя задать свой пароль', (await call('POST', '/auth/password', { token: P, body: { newPassword: 'Takeover-123' } })).status === 403);
  check('врачу платежи пациента недоступны', [401, 403].includes((await call('GET', '/patient/payments', { token: D })).status));
  const notes = await call('GET', '/patient/notifications', { token: P });
  check('уведомления без медицинских сведений', notes.status === 200 && !/диагноз|анализ|приём [а-я]+а\b/i.test(JSON.stringify(notes.json?.data ?? [])));
}

// 5б. Версия 69da061: карточки, запись по шагу, уведомления врачу, пароль, Workers AI
{
  const docs = (await call('GET', `/patient/documents?branchId=${branch}`, { token: P })).json?.data ?? [];
  check('документы помечены клиникой и карточкой, id без повторов', docs.length > 0 && docs.every((d) => typeof d.tenantId === 'string' && Number.isInteger(d.patientId)) && new Set(docs.map((d) => d.id)).size === docs.length, `${docs.length} шт.`);
  const pays = (await call('GET', `/patient/payments?branchId=${branch}`, { token: P })).json?.data ?? [];
  check('платежи помечены карточкой', pays.every((p) => Number.isInteger(p.patientId)), `${pays.length} шт.`);
  const me = await call('GET', '/me', { token: P });
  check('тестовый аккаунт: свой пароль не задан', me.json?.data?.auth?.hasPassword === false);
  // Чужой или несуществующий шаг отклоняется до любого обращения на запись в MyDoc (врач заведомо несуществующий).
  const svcId = svc.json?.data?.services?.[0]?.id;
  const foreign = await call('POST', '/patient/appointments', { token: P, body: { branchId: branch, doctorId: 999999999, serviceIds: [svcId], day: day(5), timeFrom: '10:00', idempotencyKey: crypto.randomUUID(), carePlanStepId: 'cloud-check-missing-step' } });
  check('запись по чужому шагу — 404', foreign.status === 404, `HTTP ${foreign.status}`);
  const dn = await call('GET', `/doctor/notifications?branchId=${branch}`, { token: D });
  check('врач: уведомления', dn.status === 200 && dn.json?.meta?.source === 'local', `HTTP ${dn.status}, ${dn.json?.data?.length ?? 0} шт.`);
  check('уведомления врача без медицинских сведений', !/диагноз|анализ|узи|кров|консультац/i.test(JSON.stringify(dn.json?.data ?? [])));
  check('пациенту уведомления врача недоступны', [401, 403].includes((await call('GET', `/doctor/notifications?branchId=${branch}`, { token: P })).status));
  const heart = await call('GET', `/doctor/services/search?branchId=${branch}&q=${encodeURIComponent('УЗИ сердца')}`, { token: D });
  // Ни одна услуга другой анатомии не предлагается как подходящая: либо она помечена incompatible, либо её нет.
  const items = heart.json?.data?.items ?? [];
  const kidney = items.filter((x) => /поч[еи]/i.test(x.serviceName ?? ''));
  const ok = heart.status === 200 && items.length > 0 && kidney.every((x) => !!x.incompatible) && (!!heart.json?.data?.missing || !items[0].incompatible);
  check('поиск услуги: «УЗИ сердца» — УЗИ почек помечено несовместимым, нет ЭхоКГ — сказано явно', ok, `режим ${heart.json?.data?.mode ?? '?'}, missing: ${heart.json?.data?.missing ?? '—'}, ${items.slice(0, 3).map((x) => `${x.serviceName}${x.incompatible ? ' ✕' : ''}`).join(' | ')}`);
}

// 6. Ошибки ввода не роняют шлюз
check('битый JSON — 400', (await call('POST', '/auth/demo', { body: '{oops' })).status === 400);
check('слишком большое тело — 413', (await call('POST', '/auth/demo', { body: JSON.stringify({ x: 'a'.repeat(300_000) }) })).status === 413);

// 7. Параллельные запросы разных пользователей
const t0 = performance.now();
const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => call('GET', i % 2 ? '/me' : `/clinics/${branch}/services`, { token: i % 4 < 2 ? P : D })));
const lat = burst.map((x) => x.ms).sort((a, b) => a - b);
check('20 параллельных запросов', burst.every((x) => x.status === 200), `p50 ${lat[9]} мс, p95 ${lat[18]} мс, всего ${Math.round(performance.now() - t0)} мс`);
const meP = burst.filter((x, i) => i % 2 && i % 4 < 2).every((x) => x.json?.data?.activeRole === 'patient');
const meD = burst.filter((x, i) => i % 2 && i % 4 >= 2).every((x) => x.json?.data?.activeRole === 'doctor');
check('ответы не перепутаны между пользователями', meP && meD);

// 8. Лимит к MyDoc: 3 некэшированных запроса подряд идут не чаще 1 раза в 2 с
const s0 = performance.now();
// разные услуги — разные некэшированные запросы врачей; добавочный суффикс к дате не нужен
// Каждый запуск — новые ключи кэша: свободные окна на случайный день через 40–90 дней. Без этого повторный запуск
// попадает в кэш и проверка ложно падает (39 из 40), либо ложно проходит.
const pairs = [];
for (const s of (svc.json?.data?.services ?? []).filter((x) => x.online !== false)) {
  const docs = (await call('GET', `/clinics/${branch}/doctors?serviceIds=${s.id}`, { token: P })).json?.data ?? [];
  for (const d of docs) if (pairs.length < 3) pairs.push([s.id, d.id]);
  if (pairs.length >= 3) break;
}
const far = day(40 + Math.floor(Math.random() * 50));
const q0 = performance.now();
const lim = await Promise.all(pairs.map(([sid, did]) => call('GET', `/clinics/${branch}/slots?serviceIds=${sid}&doctorId=${did}&date=${far}`, { token: P })));
const spentSlots = performance.now() - q0;
if (lim.some((x) => x.status !== 200)) console.log('  окна:', lim.map((x) => x.status).join(','));
void s0;
check(`очередь к MyDoc (интервал ${MIN_INTERVAL} мс)`, pairs.length === 3 && lim.every((x) => x.status === 200) && spentSlots >= 2 * MIN_INTERVAL * 0.9, `3 некэшированных запроса окон на ${far} за ${Math.round(spentSlots)} мс`);

// 9. Сессии
const ref = await call('POST', '/auth/refresh', { body: { refreshToken: pat.json?.data?.refreshToken } });
check('обновление сессии', ref.status === 200 && !!ref.json?.data?.accessToken);
if (process.argv.includes('--save-session')) {
  writeFileSync(SESSION_FILE, JSON.stringify({ accessToken: D, refreshToken: doc.json?.data?.refreshToken }), { mode: 0o600 });
  console.log('сессия врача сохранена для проверки после деплоя');
} else {
  const out = await call('POST', '/auth/logout', { token: ref.json?.data?.accessToken });
  check('выход', out.status === 200);
  check('после выхода токен не работает', (await call('GET', '/me', { token: ref.json?.data?.accessToken })).status === 401);
}

const failed = results.filter((x) => !x.ok).length;
console.log(`\nИтого: ${results.length - failed} из ${results.length}`);
process.exit(failed ? 1 : 0);
