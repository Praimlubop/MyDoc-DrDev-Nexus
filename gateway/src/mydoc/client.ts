/**
 * Клиент API MyDoc v1.1. Работает только на сервере: токен подписчика сюда приходит из секретов.
 *
 * - Один экземпляр на токен (подписчика). Запросы идут через очередь с минимальным интервалом,
 *   потому что API ограничивает частоту (по документации — 1 запрос в 2 секунды; тестовому токену
 *   лимит повышен, точное значение неизвестно — интервал настраивается).
 * - Ошибка определяется и по HTTP-статусу, и по `IsSuccess:false` при HTTP 200.
 * - GET-ответы справочников кэшируются в памяти с TTL.
 */

export interface MyDocEnvelope<T> {
  IsSuccess: boolean;
  Error: string | null;
  Data: T;
  Pagination?: {
    TotalCount?: number;
    Page?: number;
    Limit?: number;
    TotalPages?: number;
    NextCursor?: string | null;
    HasMore?: boolean;
  } | null;
}

export type MyDocErrorKind =
  | 'auth' // 401
  | 'forbidden' // 403
  | 'not_found' // 404 или «не найдены или нет прав»
  | 'slot_taken'
  | 'no_window'
  | 'blacklisted'
  | 'no_online_access'
  | 'busy' // GET_LOCK
  | 'validation'
  | 'upstream';

export class MyDocError extends Error {
  constructor(
    public readonly kind: MyDocErrorKind,
    public readonly upstreamMessage: string,
    public readonly httpStatus: number,
  ) {
    super(`MyDoc ${kind}: ${upstreamMessage}`);
  }
}

/** Классификация текста ошибки MyDoc. Тексты взяты из документации API v1.1. */
export function classifyMyDocError(httpStatus: number, message: string): MyDocErrorKind {
  const m = message.toLowerCase();
  if (httpStatus === 401) return 'auth';
  if (m.includes('уже занято')) return 'slot_taken';
  if (m.includes('нет подходящего окна') || m.includes('недоступно')) return 'no_window';
  if (m.includes('чёрном списке') || m.includes('черном списке')) return 'blacklisted';
  if (m.includes('нет доступа к онлайн-записи')) return 'no_online_access';
  if (m.includes('сервис занят')) return 'busy';
  if (httpStatus === 403 || m.includes('нет прав')) return 'forbidden';
  if (httpStatus === 404 || m.includes('не найден')) return 'not_found';
  if (httpStatus === 400 || httpStatus === 422 || m.includes('обязател') || m.includes('формат')) return 'validation';
  return 'upstream';
}

export interface MyDocClientOptions {
  baseUrl?: string;
  token: string;
  /** Минимальный интервал между запросами, мс. */
  minIntervalMs?: number;
  timeoutMs?: number;
  /**
   * Сколько запросов к MyDoc может ждать ответа одновременно. Частота не меняется: старты
   * по-прежнему разнесены на minIntervalMs. 1 — строго по очереди (старое поведение).
   */
  maxConcurrent?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

type Query = Record<string, string | number | undefined | null>;

export class MyDocClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private readonly maxConcurrent: number;
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  /** Одинаковые GET, которые уже ждут ответа: второй запрос получает тот же ответ, в MyDoc не уходит. */
  private readonly inflight = new Map<string, Promise<unknown>>();
  private generation = 0;
  private readonly cache = new Map<string, { expires: number; value: unknown }>();
  /** Счётчики для /v1/health и отчёта о нагрузке. */
  readonly stats = { requests: 0, cacheHits: 0, deduped: 0, errors: 0, lastLatencyMs: 0, lastOkAt: 0 };

  constructor(opts: MyDocClientOptions) {
    this.baseUrl = (opts.baseUrl ?? 'https://api.my-doc.kz/api').replace(/\/$/, '');
    this.token = opts.token;
    this.minIntervalMs = opts.minIntervalMs ?? 2000;
    this.timeoutMs = opts.timeoutMs ?? 15000;
    this.maxConcurrent = Math.max(1, Math.floor(opts.maxConcurrent ?? 1));
    // В Workers глобальный fetch нельзя вызывать как метод чужого объекта («Illegal invocation») — оборачиваем.
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** GET с кэшем. ttlMs = 0 — без кэша. */
  async get<T>(path: string, query: Query = {}, ttlMs = 0): Promise<MyDocEnvelope<T>> {
    const url = this.url(path, query);
    if (ttlMs > 0) {
      const hit = this.cache.get(url);
      if (hit && hit.expires > this.now()) {
        this.stats.cacheHits++;
        return hit.value as MyDocEnvelope<T>;
      }
    }
    // Права уже проверены маршрутом: одинаковый адрес значит тот же пациент и тот же фильтр.
    const same = this.inflight.get(url);
    if (same) {
      this.stats.deduped++;
      return same as Promise<MyDocEnvelope<T>>;
    }
    const gen = this.generation;
    const p = this.request<T>('GET', url).then((res) => {
      // Ответ, начатый до записи, в кэш не кладём: он мог устареть.
      if (ttlMs > 0 && gen === this.generation) this.cache.set(url, { expires: this.now() + ttlMs, value: res });
      return res;
    });
    this.inflight.set(url, p);
    p.then(
      () => this.inflight.get(url) === p && this.inflight.delete(url),
      () => this.inflight.get(url) === p && this.inflight.delete(url),
    );
    return p;
  }

  /** Все страницы курсорного списка. Ограничение maxPages защищает от лавины запросов. */
  async getAllCursor<T>(path: string, query: Query = {}, maxPages = 10, ttlMs = 0): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | null | undefined;
    for (let i = 0; i < maxPages; i++) {
      const res = await this.get<T[]>(path, { ...query, cursor: cursor ?? undefined, limit: query.limit ?? 100 }, ttlMs);
      out.push(...(res.Data ?? []));
      cursor = res.Pagination?.NextCursor;
      if (!res.Pagination?.HasMore || !cursor) break;
    }
    return out;
  }

  async post<T>(path: string, body: unknown): Promise<MyDocEnvelope<T>> {
    this.invalidate();
    return this.request<T>('POST', this.url(path), body);
  }

  async patch<T>(path: string, body: unknown): Promise<MyDocEnvelope<T>> {
    this.invalidate();
    return this.request<T>('PATCH', this.url(path), body);
  }

  async delete<T>(path: string, query: Query = {}): Promise<MyDocEnvelope<T>> {
    this.invalidate();
    return this.request<T>('DELETE', this.url(path, query));
  }

  /** После записи сбрасываем кэш слотов и услуг (у них меняется число окон). */
  invalidate(prefix?: string): void {
    this.generation++;
    // После записи новые чтения не должны присоединяться к ответам, начатым до неё.
    if (!prefix) this.inflight.clear();
    else for (const key of [...this.inflight.keys()]) if (key.includes(prefix)) this.inflight.delete(key);
    for (const key of this.cache.keys()) {
      if (!prefix || key.includes(prefix)) this.cache.delete(key);
    }
  }

  private url(path: string, query: Query = {}): string {
    const qs = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    return `${this.baseUrl}/${path.replace(/^\//, '')}${qs ? `?${qs}` : ''}`;
  }

  private request<T>(method: string, url: string, body?: unknown): Promise<MyDocEnvelope<T>> {
    if (this.maxConcurrent === 1) {
      const run = async () => {
        const wait = this.lastRequestAt + this.minIntervalMs - this.now();
        if (wait > 0) await this.sleep(wait);
        this.lastRequestAt = this.now();
        return this.send<T>(method, url, body);
      };
      const p = this.queue.then(run, run);
      this.queue = p.catch(() => undefined);
      return p;
    }
    // Несколько запросов могут ждать ответа, но стартуют не чаще одного в minIntervalMs.
    return this.acquire().then(async () => {
      try {
        const slot = Math.max(this.now(), this.lastRequestAt + this.minIntervalMs);
        this.lastRequestAt = slot;
        const wait = slot - this.now();
        if (wait > 0) await this.sleep(wait);
        return await this.send<T>(method, url, body);
      } finally {
        this.release();
      }
    });
  }

  private acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(() => { this.active++; resolve(); }));
  }

  private release(): void {
    this.active--;
    this.waiting.shift()?.();
  }

  private async send<T>(method: string, url: string, body?: unknown): Promise<MyDocEnvelope<T>> {
    const started = this.now();
    this.stats.requests++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let status = 0;
    let json: MyDocEnvelope<T> | null = null;
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: this.token,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      status = res.status;
      json = (await res.json().catch(() => null)) as MyDocEnvelope<T> | null;
    } catch (e) {
      this.stats.errors++;
      throw new MyDocError('upstream', e instanceof Error ? e.message : 'network error', 0);
    } finally {
      clearTimeout(timer);
      this.stats.lastLatencyMs = this.now() - started;
    }
    if (!json || typeof json !== 'object') {
      this.stats.errors++;
      throw new MyDocError('upstream', `Некорректный ответ (HTTP ${status})`, status);
    }
    if (status >= 400 || json.IsSuccess === false) {
      this.stats.errors++;
      const msg = json.Error ?? `HTTP ${status}`;
      throw new MyDocError(classifyMyDocError(status, msg), msg, status);
    }
    this.stats.lastOkAt = this.now();
    return json;
  }
}
