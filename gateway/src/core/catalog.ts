/**
 * Справочники подписчика с кэшем: филиалы, услуги, сотрудники, должности, источники.
 * Справочники меняются редко — TTL 10 минут. Слоты — 30 секунд.
 */
import type { Clinic } from '../../../contracts/api.ts';
import type {
  RawBranch,
  RawPosition,
  RawService,
  RawUser,
  RawUserPosition,
} from '../mydoc/mappers.ts';
import type { Tenant } from './tenants.ts';

export const TTL = { reference: 10 * 60_000, slots: 30_000, booking: 60_000 };

export class Catalog {
  constructor(private readonly tenant: Tenant) {}

  get tenantId() {
    return this.tenant.config.id;
  }

  async branches(): Promise<RawBranch[]> {
    return (await this.tenant.client.get<RawBranch[]>('branches', { limit: 100 }, TTL.reference)).Data ?? [];
  }

  async clinics(): Promise<Clinic[]> {
    const cfg = this.tenant.config;
    return (await this.branches()).map((b) => ({
      tenantId: cfg.id,
      tenantName: cfg.name,
      branchId: b.id,
      name: b.short_name?.trim() || b.name.trim(),
      shortName: b.name.trim(),
      address: cfg.branchAddresses[b.id] ?? null,
      accentColor: cfg.branchAccents[b.id] ?? '#2457D6',
    }));
  }

  async hasBranch(branchId: number): Promise<boolean> {
    return (await this.branches()).some((b) => b.id === branchId);
  }

  async services(): Promise<RawService[]> {
    return (await this.tenant.client.get<RawService[]>('services', { limit: 500 }, TTL.reference)).Data ?? [];
  }

  async serviceName(id: number): Promise<string> {
    return (await this.services()).find((s) => s.id === id)?.name.trim() ?? `Услуга №${id}`;
  }

  async users(): Promise<RawUser[]> {
    return (await this.tenant.client.get<RawUser[]>('users', { limit: 500 }, TTL.reference)).Data ?? [];
  }

  async positions(): Promise<RawPosition[]> {
    return (await this.tenant.client.get<RawPosition[]>('positions', { limit: 500 }, TTL.reference)).Data ?? [];
  }

  async userPositions(): Promise<RawUserPosition[]> {
    return (await this.tenant.client.get<RawUserPosition[]>('userpositions', { limit: 500 }, TTL.reference)).Data ?? [];
  }

  async doctorName(id: number): Promise<string> {
    return (await this.users()).find((u) => u.id === id)?.fullname.trim() ?? 'Врач клиники';
  }

  /** Синхронные функции-резолверы имён для мапперов (после одной загрузки справочников). */
  async resolvers() {
    const [services, users] = await Promise.all([this.services(), this.users()]);
    const sMap = new Map(services.map((s) => [s.id, s.name.trim()]));
    const uMap = new Map(users.map((u) => [u.id, u.fullname.trim()]));
    return {
      serviceName: (id: number) => sMap.get(id) ?? `Услуга №${id}`,
      doctorName: (id: number) => uMap.get(id) ?? 'Врач клиники',
    };
  }

  /** ID источника пациента для записей из приложения. ID берём из API, а не хардкодим (ответ заказчика). */
  async sourceId(): Promise<number> {
    const list = (await this.tenant.client.get<Array<{ id: number; name: string }>>('patientsources', { limit: 100 }, TTL.reference)).Data ?? [];
    const wanted = this.tenant.config.sourceName.toLowerCase();
    const found = list.find((s) => s.name.toLowerCase().includes(wanted)) ?? list[0];
    if (!found) throw new Error('У подписчика нет источников пациентов');
    return found.id;
  }

  async countryIdKZ(): Promise<number> {
    const list = (await this.tenant.client.get<Array<{ id: number }>>('countries', { code: 'KZ' }, TTL.reference)).Data ?? [];
    return list[0]?.id ?? 1;
  }
}
