/** Сборка шлюза. Один и тот же код запускается в Node (локально, в инфраструктуре MyDoc) и в edge-рантайме. */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { CONTRACT_VERSION } from '../../contracts/api.ts';
import { GatewayError, envelope, errorBody, fromMyDoc } from './core/http.ts';
import { randomToken } from './core/crypto.ts';
import { parsePhoneList, rateLimit, sessionRateLimit } from './core/guard.ts';
import { Sessions } from './core/session.ts';
import { Store } from './core/store.ts';
import { TenantRegistry, type Env } from './core/tenants.ts';
import { MyDocError } from './mydoc/client.ts';
import { authRoutes } from './routes/auth.ts';
import { managerRoutes } from './routes/manager.ts';
import { parseManagerAccounts } from './core/credentials.ts';
import { bookingRoutes } from './routes/booking.ts';
import { protocolRoutes } from './routes/protocols.ts';
import { doctorRoutes } from './routes/doctor.ts';
import { careRoutes } from './routes/care.ts';
import { scheduleRoutes } from './routes/schedule.ts';
import { publicRoutes } from './routes/public.ts';
import { integrationRoutes } from './routes/integration.ts';
import { ENGINE_VERSION } from './care/engine.ts';
import { financeRoutes } from './routes/finance.ts';
import { pruner } from './core/retention.ts';
import { SemanticSearch, type EmbeddingProvider } from './care/semantic.ts';

export interface AppDeps {
  registry?: TenantRegistry;
  store?: Store;
  now?: () => number;
  /** Модель эмбеддингов (Workers AI BGE-M3). Нет — подбор работает на правилах, памяти врача и поиске по словам. */
  embeddings?: EmbeddingProvider | null;
}

export function createApp(env: Env, deps: AppDeps = {}) {
  const registry = deps.registry ?? new TenantRegistry(env);
  const store = deps.store ?? new Store();
  const secret = env.SESSION_SECRET || randomToken(32);
  if (!env.SESSION_SECRET) console.warn('SESSION_SECRET не задан: сессии не переживут перезапуск.');
  const demoMode = env.DEMO_MODE === '1';
  // Демо-режим — только на изолированном тестовом стенде. В боевом окружении шлюз с ним не запустится.
  if (demoMode && env.GATEWAY_ENV === 'production') throw new Error('DEMO_MODE=1 запрещён при GATEWAY_ENV=production.');
  // Демо-режим только поверх тестовых стендов с синтетическими данными.
  if (demoMode && registry.all().some((t) => !t.config.testStand)) throw new Error('DEMO_MODE=1 допустим только для тестовых стендов (testStand).');
  const demoPhones = demoMode ? parsePhoneList(env.DEMO_PHONES) : new Set<string>();
  const demoAccount = (raw: string | undefined) => {
    const phone = [...parsePhoneList(raw)][0];
    if (raw && (!phone || !demoPhones.has(phone))) console.warn('Номер демо-аккаунта не входит в DEMO_PHONES и не используется.');
    return phone && demoPhones.has(phone) ? phone : undefined;
  };
  const demoAccounts = { patient: demoAccount(env.DEMO_PATIENT_PHONE), doctor: demoAccount(env.DEMO_DOCTOR_PHONE) };
  const demoGuestPhone = demoAccount(env.DEMO_GUEST_PHONE);
  // Кнопки быстрого входа без пароля (решение 14.12: на финале скрыты — заказчик просил входить своими аккаунтами).
  // DEMO_QUICK_LOGIN=0 прячет кнопки и закрывает /auth/demo без демонстрационного случая Nexus; вход по паролю не меняется.
  const quickLogin = env.DEMO_QUICK_LOGIN !== '0';
  const demoPassword = env.DEMO_PASSWORD && env.DEMO_PASSWORD.length >= 8 ? env.DEMO_PASSWORD : undefined;
  if (demoMode && env.DEMO_PASSWORD && !demoPassword) console.warn('DEMO_PASSWORD короче 8 символов: демо-пароль выключен.');
  if (demoMode && demoPhones.size === 0) console.warn('DEMO_PHONES пуст: демо-доступ не работает ни для одного номера.');
  const presetAccounts = parsePresetAccounts(env.PRESET_ACCOUNTS, registry.all().every((t) => t.config.testStand));
  const managerAccounts = parseManagerAccounts(env.MANAGER_ACCOUNTS, registry, demoPhones);
  const trustProxy = env.TRUST_PROXY === 'cloudflare' ? 'cloudflare' : env.TRUST_PROXY === '1';
  const sessions = new Sessions({ store, secret, now: deps.now });
  const app = new Hono();

  const prune = pruner(store, deps.now ?? Date.now);
  app.use('*', secureHeaders());
  app.use('/v1/*', async (_c, next) => {
    prune();
    await next();
  });
  app.use('*', async (c, next) => {
    c.header('X-Contract-Version', String(CONTRACT_VERSION));
    c.header('Cache-Control', 'no-store');
    await next();
  });
  // Приложение нативное и CORS не нужен. Для веб-просмотра разрешаем только явно перечисленные адреса.
  const origins = (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length) app.use('/v1/*', cors({ origin: origins, allowHeaders: ['Content-Type', 'Authorization'], maxAge: 600 }));
  app.use('/v1/*', bodyLimit({ maxSize: 256 * 1024, onError: () => { throw new GatewayError('VALIDATION', 413, 'Слишком большой запрос.'); } }));
  // Без входа: 120 в минуту на IP (как раньше). С подтверждённой сессией: 120 на сессию и общий потолок на IP,
  // чтобы эксперты в одной Wi-Fi-сети не мешали друг другу. Защита от перебора паролей — отдельный лимит /auth/* и блокировка номера.
  app.use(
    '/v1/*',
    sessionRateLimit({
      anonPerIp: Number(env.RATE_LIMIT_PER_MIN ?? 120),
      perSession: Number(env.RATE_LIMIT_PER_SESSION_PER_MIN ?? env.RATE_LIMIT_PER_MIN ?? 120),
      sessionsPerIp: Number(env.RATE_LIMIT_SESSIONS_PER_IP_PER_MIN ?? env.RATE_LIMIT_PER_MIN ?? 120),
      windowMs: 60_000,
      trustProxy,
      now: deps.now,
      sessionId: async (token) => (await sessions.fromAccessToken(token)).sid,
    }),
  );
  app.use('/v1/auth/*', rateLimit({ name: 'auth', max: Number(env.AUTH_RATE_LIMIT_PER_MIN ?? 20), windowMs: 60_000, trustProxy, now: deps.now }));

  app.get('/v1/health', (c) =>
    c.json(
      envelope(
        {
          ok: true,
          demoMode,
          testStand: registry.all().every((t) => t.config.testStand),
          // Вход — функция шлюза (в API MyDoc его нет); данные — из MyDoc.
          auth: 'gateway-local',
          contractVersion: CONTRACT_VERSION,
          ...(demoMode
            ? { demo: { patientLogin: quickLogin && !!demoAccounts.patient, doctorLogin: quickLogin && !!demoAccounts.doctor, ...(demoGuestPhone ? { guestPhone: demoGuestPhone } : {}) } }
            : {}),
          instance: env.GATEWAY_INSTANCE === 'backup' ? 'backup' : 'primary',
          engineVersion: ENGINE_VERSION,
          // Смысловой поиск: модель подключена и не выключена. Включается только для клиник тестового стенда.
          semantic: deps.embeddings && env.SEMANTIC_SEARCH !== '0' ? deps.embeddings.model : 'off',
          tenants: registry.all().map((t) => ({ id: t.config.id, stats: t.client.stats })),
        },
        { source: 'live' },
      ),
    ),
  );

  app.route('/v1', publicRoutes(registry));
  app.route(
    '/v1',
    integrationRoutes({
      registry,
      now: deps.now,
      gateway: {
        commit: env.GATEWAY_COMMIT ?? 'dev',
        engineVersion: ENGINE_VERSION,
        contractVersion: CONTRACT_VERSION,
        instance: env.GATEWAY_INSTANCE === 'backup' ? 'backup' : 'primary',
        semantic: deps.embeddings && env.SEMANTIC_SEARCH !== '0' ? deps.embeddings.model : 'off',
      },
    }),
  );
  app.route('/v1', authRoutes({ registry, store, sessions, secret, demoMode, demoPassword, demoPhones, demoAccounts, quickLogin, presetAccounts, managerAccounts, now: deps.now }));
  app.route(
    '/v1',
    bookingRoutes({ registry, store, sessions, secret, demoMode, demoPhones, demoWritesPerHour: Number(env.DEMO_WRITES_PER_HOUR ?? 20), demoSessionWritesPerHour: Number(env.DEMO_SESSION_WRITES_PER_HOUR ?? 5), now: deps.now }),
  );

  app.route('/v1', protocolRoutes({ registry, sessions, store, now: deps.now }));
  app.route('/v1', doctorRoutes({ registry, sessions, store, now: deps.now }));
  const semantic = new SemanticSearch({ store, vectorStore: new Store(), provider: env.SEMANTIC_SEARCH === '0' ? null : (deps.embeddings ?? null), now: deps.now ?? Date.now });
  app.route('/v1', careRoutes({ registry, sessions, store, semantic, now: deps.now, demoPatientPhone: demoMode ? demoAccounts.patient : undefined }));
  app.route('/v1', scheduleRoutes({ registry, sessions, store, now: deps.now }));
  app.route('/v1', managerRoutes({ registry, sessions, store, now: deps.now, realData: env.MANAGER_REAL_DATA === '1' }));
  app.route('/v1', financeRoutes({ registry, sessions, store, secret, now: deps.now }));

  app.notFound((c) => c.json(errorBody(new GatewayError('NOT_FOUND', 404, 'Маршрут не найден.'), crypto.randomUUID()), 404));

  app.onError((err, c) => {
    const correlationId = crypto.randomUUID();
    const ge =
      err instanceof GatewayError
        ? err
        : err instanceof MyDocError
          ? fromMyDoc(err)
          : new GatewayError('INTERNAL', 500, 'Что-то пошло не так. Попробуйте ещё раз.', true);
    // В лог — только код и тип ошибки, без тела запроса и персональных данных.
    console.error(`[${correlationId}] ${c.req.method} ${c.req.path} → ${ge.code}`, err instanceof MyDocError ? err.kind : err.message);
    return c.json(errorBody(ge, correlationId), ge.status as 400);
  });

  return app;
}

/**
 * Учётные записи заказчика из секрета PRESET_ACCOUNTS: JSON [{ role, phone, hash }], hash — PBKDF2 (scripts/preset-accounts.mjs).
 * Только поверх тестовых стендов: в боевом подключении пароли пациентов задают сами пациенты.
 */
export function parsePresetAccounts(raw: string | undefined, testStandOnly: boolean): Map<string, string> {
  const out = new Map<string, string>();
  if (!raw) return out;
  if (!testStandOnly) {
    console.warn('PRESET_ACCOUNTS допустим только для тестовых стендов: не используется.');
    return out;
  }
  try {
    const list = JSON.parse(raw) as Array<{ role?: unknown; phone?: unknown; hash?: unknown }>;
    for (const item of Array.isArray(list) ? list : []) {
      const phone = String(item.phone ?? '').replace(/\D/g, '');
      const ok = (item.role === 'patient' || item.role === 'doctor') && /^7\d{10}$/.test(phone) && typeof item.hash === 'string' && /^pbkdf2\$[\w-]+\$[\w-]+$/.test(item.hash);
      if (ok) out.set(`${item.role}:${phone}`, item.hash as string);
      else console.warn('PRESET_ACCOUNTS: запись пропущена — неверный формат.');
    }
  } catch {
    console.warn('PRESET_ACCOUNTS: не JSON, не используется.');
  }
  return out;
}
