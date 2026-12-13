/**
 * Запуск шлюза в Cloudflare Workers (тестовое облако для модерации).
 *
 * Весь шлюз живёт в одном Durable Object: один экземпляр — общие лимиты к MyDoc (1 запрос в 2 с на клинику),
 * общие счётчики защиты и одно хранилище. Хранилище — встроенный SQLite объекта: переживает перезапуск,
 * простой и повторное развёртывание. Код шлюза тот же, что в Node (`createApp`), меняется только хранение.
 */
import { createApp } from './app.ts';
import { workersAiProvider, type AiBinding } from './care/semantic.ts';
import { Store, type Collection } from './core/store.ts';
import type { Env } from './core/tenants.ts';

interface SqlCursor {
  toArray(): Array<Record<string, unknown>>;
}
interface DurableState {
  storage: {
    sql: { exec(query: string, ...bindings: unknown[]): SqlCursor };
    transactionSync<T>(fn: () => T): T;
  };
}
interface DurableNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}
type WorkerEnv = Record<string, string | DurableNamespace | AiBinding | undefined> & { GATEWAY?: DurableNamespace; AI?: AiBinding };

/** Строка SQLite ограничена 2 МБ; кириллица — до 2 байт на символ, поэтому режем с запасом. */
const CHUNK = 400_000;

export class Gateway {
  private readonly app: ReturnType<typeof createApp>;
  private readonly store: Store;
  private saved = '';

  constructor(state: DurableState, env: WorkerEnv) {
    const { sql } = state.storage;
    sql.exec('CREATE TABLE IF NOT EXISTS store_chunks (i INTEGER PRIMARY KEY, v TEXT NOT NULL)');
    this.store = new Store({
      load: () => {
        const rows = sql.exec('SELECT v FROM store_chunks ORDER BY i').toArray();
        if (rows.length === 0) return null;
        this.saved = rows.map((r) => String(r.v)).join('');
        return JSON.parse(this.saved) as Record<string, Collection>;
      },
      save: (data) => {
        const json = JSON.stringify(data);
        if (json === this.saved) return;
        state.storage.transactionSync(() => {
          sql.exec('DELETE FROM store_chunks');
          for (let i = 0, n = 0; i < json.length; i += CHUNK, n++) sql.exec('INSERT INTO store_chunks (i, v) VALUES (?, ?)', n, json.slice(i, i + CHUNK));
        });
        this.saved = json;
      },
    });
    // В env есть привязки (объекты), шлюзу нужны только строки.
    const vars: Env = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string'));
    // Workers AI (BGE-M3) — только для клиник тестового стенда; без привязки подбор работает без модели.
    this.app = createApp(vars, { store: this.store, embeddings: env.AI ? workersAiProvider(env.AI) : null });
  }

  async fetch(request: Request): Promise<Response> {
    try {
      return await this.app.fetch(request);
    } finally {
      // Пишем сразу после запроса: отложенная запись могла бы не успеть, если объект выгрузят.
      this.store.flushNow();
    }
  }
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (!env.GATEWAY) return Promise.resolve(new Response('Gateway binding missing', { status: 500 }));
    return env.GATEWAY.get(env.GATEWAY.idFromName('gateway')).fetch(request);
  },
};
