/**
 * Публичные маршруты — гостевой режим («без первичной регистрации, пусть заходят все»).
 * Отдают только то, что клиника и так публикует для онлайн-записи: филиалы, услуги, врачей, окна.
 * Персональных и медицинских данных здесь нет.
 */
import { Hono } from 'hono';
import type { Clinic, DaySlots, Doctor, Service, ServiceCategory } from '../../../contracts/api.ts';
import { Catalog, TTL } from '../core/catalog.ts';
import { badRequest, envelope, notFound } from '../core/http.ts';
import type { TenantRegistry } from '../core/tenants.ts';
import {
  mapBookingService,
  mapCategory,
  mapDoctor,
  sliceWindows,
  type RawAvailability,
  type RawBookingService,
  type RawBookingStaff,
  type RawCategory,
} from '../mydoc/mappers.ts';

/** Находит подписчика, которому принадлежит филиал. */
export async function resolveBranch(registry: TenantRegistry, branchId: number) {
  if (!Number.isInteger(branchId) || branchId <= 0) throw badRequest('Некорректный филиал.');
  for (const tenant of registry.all()) {
    const catalog = new Catalog(tenant);
    if (await catalog.hasBranch(branchId)) return { tenant, catalog };
  }
  throw notFound('Филиал не найден.');
}

export function parseIds(raw: string | undefined): number[] {
  if (!raw) return [];
  const ids = raw.split(',').map((x) => Number(x.trim()));
  if (ids.some((x) => !Number.isInteger(x) || x <= 0)) throw badRequest('Некорректный список услуг.');
  return [...new Set(ids)];
}

export function publicRoutes(registry: TenantRegistry) {
  const r = new Hono();

  r.get('/clinics', async (c) => {
    const all: Clinic[] = [];
    for (const tenant of registry.all()) all.push(...(await new Catalog(tenant).clinics()));
    return c.json(envelope(all, { source: 'live' }));
  });

  r.get('/clinics/:branchId/services', async (c) => {
    const branchId = Number(c.req.param('branchId'));
    const { tenant } = await resolveBranch(registry, branchId);
    const res = await tenant.client.get<{ categories: RawCategory[]; services: RawBookingService[] }>(
      'bookingservices',
      { branch_id: branchId },
      TTL.booking,
    );
    const data: { categories: ServiceCategory[]; services: Service[] } = {
      categories: (res.Data?.categories ?? []).map(mapCategory),
      services: (res.Data?.services ?? []).map(mapBookingService),
    };
    return c.json(envelope(data, { source: 'live', tenantId: tenant.config.id, branchId }));
  });

  r.get('/clinics/:branchId/doctors', async (c) => {
    const branchId = Number(c.req.param('branchId'));
    const serviceIds = parseIds(c.req.query('serviceIds'));
    const { tenant } = await resolveBranch(registry, branchId);
    const res = await tenant.client.get<RawBookingStaff[]>(
      'bookingstaff',
      { branch_id: branchId, service_ids: serviceIds.join(',') || undefined },
      TTL.booking,
    );
    const data: Doctor[] = (res.Data ?? []).map(mapDoctor);
    return c.json(envelope(data, { source: 'live', tenantId: tenant.config.id, branchId }));
  });

  r.get('/clinics/:branchId/slots', async (c) => {
    const branchId = Number(c.req.param('branchId'));
    const serviceIds = parseIds(c.req.query('serviceIds'));
    const doctorId = Number(c.req.query('doctorId'));
    const date = c.req.query('date');
    if (serviceIds.length === 0) throw badRequest('Выберите услугу.');
    if (!Number.isInteger(doctorId) || doctorId <= 0) throw badRequest('Выберите врача.');
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('Дата в формате ГГГГ-ММ-ДД.');
    const { tenant } = await resolveBranch(registry, branchId);
    const res = await tenant.client.get<RawAvailability>(
      'bookingavailability',
      { branch_id: branchId, service_ids: serviceIds.join(','), staff_id: doctorId, datetime: date },
      TTL.slots,
    );
    const raw = res.Data;
    const data: DaySlots = sliceWindows(raw, raw.min_duration ?? 0);
    return c.json(envelope(data, { source: 'live', tenantId: tenant.config.id, branchId }));
  });

  return r;
}
