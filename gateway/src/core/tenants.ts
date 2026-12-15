/**
 * Реестр подписчиков MyDoc. Подключение новой клиники = новая запись здесь + токен в секретах.
 * Новая сборка приложения не нужна (ТЗ §1).
 *
 * Тестовый стенд: один подписчик «MD» с двумя филиалами (2 — «MD», 19 — «MD - 2»).
 * MD-2 не отдельная организация (БИН «0»), поэтому это ОДИН tenant с двумя филиалами.
 */
import { MyDocClient } from '../mydoc/client.ts';

export interface TenantConfig {
  id: string;
  name: string;
  tokenEnv: string;
  /** Цвета филиалов для интерфейса. */
  branchAccents: Record<number, string>;
  branchAddresses: Record<number, string | null>;
  /** ID источника «откуда пришёл пациент» для записей из приложения. Берётся из /patientsources. */
  sourceName: string;
  /** Тестовый стенд с синтетическими данными. Демо-режим шлюза работает, только если все подписчики — тестовые. */
  testStand: boolean;
}

export const TENANTS: TenantConfig[] = [
  {
    id: 'md',
    name: 'MD (тестовый подписчик)',
    tokenEnv: 'MYDOC_TOKEN_MD',
    branchAccents: { 2: '#2457D6', 19: '#0F8A7E' },
    branchAddresses: { 2: null, 19: null },
    sourceName: 'Интернет',
    testStand: true,
  },
];

export interface Tenant {
  config: TenantConfig;
  client: MyDocClient;
}

export type Env = Record<string, string | undefined>;

export class TenantRegistry {
  private readonly tenants = new Map<string, Tenant>();

  constructor(env: Env, configs: TenantConfig[] = TENANTS, clientFactory?: (token: string) => MyDocClient) {
    const minIntervalMs = Number(env.MYDOC_MIN_INTERVAL_MS ?? 2000);
    for (const config of configs) {
      const token = env[config.tokenEnv];
      if (!token) continue; // клиника без токена просто не подключена
      const client = clientFactory ? clientFactory(token) : new MyDocClient({ token, minIntervalMs, maxConcurrent: Number(env.MYDOC_MAX_CONCURRENT ?? 1) });
      this.tenants.set(config.id, { config, client });
    }
  }

  get(tenantId: string): Tenant | undefined {
    return this.tenants.get(tenantId);
  }

  all(): Tenant[] {
    return [...this.tenants.values()];
  }
}
