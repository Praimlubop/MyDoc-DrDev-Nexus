/**
 * Проверка интеграции с MyDoc — для заказчика и жюри.
 *
 * Шлюз сам, по запросу, делает настоящие вызовы API MyDoc по каждому филиалу и отдаёт только обезличенные
 * количества: филиалы, услуги онлайн-записи, врачи на услугу, даты со свободными окнами. Ни токенов, ни пациентов,
 * ни медицинских данных. Заранее записанных результатов нет: каждое число — из ответа MyDoc, со временем ответа.
 * Результат держим 60 секунд, чтобы частые открытия экрана не нагружали API клиники.
 */
import { Hono } from 'hono';
import type { IntegrationProbe, IntegrationStatus } from '../../../contracts/api.ts';
import { envelope } from '../core/http.ts';
import type { Tenant, TenantRegistry } from '../core/tenants.ts';
import { MyDocError } from '../mydoc/client.ts';
import type { RawAvailability, RawBookingService, RawBookingStaff, RawBranch } from '../mydoc/mappers.ts';

const CACHE_MS = 60_000;

export interface IntegrationDeps {
  registry: TenantRegistry;
  gateway: IntegrationStatus['gateway'];
  now?: () => number;
}

export function integrationRoutes(deps: IntegrationDeps) {
  const r = new Hono();
  const now = deps.now ?? Date.now;
  let cached: { at: number; data: IntegrationStatus } | null = null;
  let inflight: Promise<IntegrationStatus> | null = null;

  r.get('/integration/status', async (c) => {
    if (!cached || now() - cached.at > CACHE_MS) {
      inflight ??= collect(deps, now).finally(() => {
        inflight = null;
      });
      const data = await inflight;
      cached = { at: now(), data };
    }
    return c.json(envelope({ ...cached.data, cachedForSec: Math.round((now() - cached.at) / 1000) }, { source: 'live' }));
  });

  return r;
}

async function collect(deps: IntegrationDeps, now: () => number): Promise<IntegrationStatus> {
  const started = now();
  // Подписчики независимы (свой токен и своя очередь запросов) — опрашиваем параллельно.
  const tenants = await Promise.all(deps.registry.all().map((t) => probeTenant(t, now)));
  return {
    checkedAt: new Date(started).toISOString(),
    durationMs: now() - started,
    cachedForSec: 0,
    gateway: deps.gateway,
    tenants,
  };
}

async function probeTenant(tenant: Tenant, now: () => number): Promise<IntegrationStatus['tenants'][number]> {
  const cfg = tenant.config;
  const out: IntegrationStatus['tenants'][number] = {
    tenantId: cfg.id,
    name: cfg.name,
    testStand: cfg.testStand,
    branches: [],
    probes: [],
    lastOkAt: null,
    requests: 0,
    errors: 0,
  };
  const branches = await call(tenant, now, 'GET /branches', (d: RawBranch[]) => d.length, () =>
    tenant.client.get<RawBranch[]>('branches', { limit: 100 }),
  );
  out.probes.push(branches.probe);
  for (const b of branches.data ?? []) {
    const probes: IntegrationProbe[] = [];
    const services = await call(tenant, now, 'GET /bookingservices', (d: { services: RawBookingService[] }) => d.services?.length ?? 0, () =>
      tenant.client.get<{ services: RawBookingService[] }>('bookingservices', { branch_id: b.id }),
    );
    probes.push(services.probe);
    // Для проверки окон берём услугу, у которой MyDoc сам показывает ближайшую дату записи.
    const svc = (services.data?.services ?? []).find((s) => s.first_date) ?? services.data?.services?.[0];
    let sample: string | null = null;
    if (svc) {
      sample = svc.name.trim();
      const staff = await call(tenant, now, 'GET /bookingstaff', (d: RawBookingStaff[]) => d.length, () =>
        tenant.client.get<RawBookingStaff[]>('bookingstaff', { branch_id: b.id, service_ids: String(svc.id) }),
      );
      probes.push(staff.probe);
      const doc = staff.data?.[0];
      if (doc) {
        const avail = await call(tenant, now, 'GET /bookingavailability', (d: RawAvailability) => d.available_dates?.length ?? 0, () =>
          tenant.client.get<RawAvailability>('bookingavailability', { branch_id: b.id, service_ids: String(svc.id), staff_id: doc.id }),
        );
        probes.push(avail.probe);
      }
    }
    out.branches.push({ branchId: b.id, name: (b.short_name?.trim() || b.name.trim()), sampleService: sample, probes });
  }
  out.lastOkAt = tenant.client.stats.lastOkAt ? new Date(tenant.client.stats.lastOkAt).toISOString() : null;
  out.requests = tenant.client.stats.requests;
  out.errors = tenant.client.stats.errors;
  return out;
}

async function call<T>(
  tenant: Tenant,
  now: () => number,
  method: string,
  count: (d: T) => number,
  run: () => Promise<{ Data: T }>,
): Promise<{ data: T | null; probe: IntegrationProbe }> {
  const at = now();
  try {
    const res = await run();
    // Время ответа MyDoc без ожидания в очереди: клиент замеряет его сам на последнем запросе.
    return { data: res.Data, probe: { method, ok: true, latencyMs: tenant.client.stats.lastLatencyMs, count: count(res.Data), error: null } };
  } catch (e) {
    // Текст ошибки MyDoc не показываем: только класс ошибки, без адресов и параметров.
    const kind = e instanceof MyDocError ? e.kind : 'upstream';
    return { data: null, probe: { method, ok: false, latencyMs: now() - at, count: null, error: kind } };
  }
}
