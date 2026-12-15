/**
 * Семантический поиск услуг прайса: нейросеть BGE-M3 (Workers AI) + обычное совпадение слов.
 *
 * Что модель делает: ранжирует услуги прайса по смыслу запроса врача или текста рекомендации.
 * Чего модель не делает: не выбирает услугу сама и не обходит проверки совместимости движка. Сходство по смыслу —
 * не эквивалентность: «МРТ коленного сустава» и «МРТ головного мозга» близки по векторам, но это разные услуги.
 * Поэтому каждый кандидат проходит guard (анатомия, материал, возбудитель, тип процедуры, отрицания), а итог
 * всегда подтверждает врач.
 *
 * Ограничения (решение пользователя 13.12):
 * - только тестовый стенд и синтетические данные: для клиники без testStand модель не вызывается;
 * - в модель уходят только названия услуг прайса и короткий запрос (до 200 символов), без ФИО и данных пациента;
 * - суточный бюджет токенов и лимит вызовов в минуту — внутри бесплатного тарифа Workers AI; превысили — поиск по словам;
 * - модель недоступна или отвечает дольше таймаута — поиск по словам, приложение работает как раньше;
 * - провайдер за интерфейсом EmbeddingProvider: его можно заменить локальной моделью.
 */
import type { Service } from '../../../contracts/api.ts';
import { redact } from '../nexus/privacy.ts';
import type { Store } from '../core/store.ts';
import { normalize, similarity, stripDue } from './engine.ts';

export interface EmbeddingProvider {
  readonly model: string;
  embed(texts: string[]): Promise<number[][]>;
}

/** Минимальный интерфейс привязки Workers AI, чтобы не тянуть типы рантайма в Node. */
export interface AiBinding {
  run(model: string, input: { text: string[] }): Promise<unknown>;
}

export const BGE_M3 = '@cf/baai/bge-m3';

export function workersAiProvider(ai: AiBinding, model = BGE_M3): EmbeddingProvider {
  return {
    model,
    async embed(texts) {
      const out = (await ai.run(model, { text: texts })) as { data?: number[][] };
      if (!Array.isArray(out?.data) || out.data.length !== texts.length) throw new Error('Workers AI: неожиданный ответ');
      return out.data;
    },
  };
}

export const SEMANTIC_POLICY = {
  /** Примерно 2 000 нейронов в сутки из бесплатных 10 000 (BGE-M3: 1 075 нейронов на миллион токенов). */
  dailyTokenBudget: 2_000_000,
  callsPerMinute: 30,
  /** Один пользователь не может занять весь лимит: вызовов модели в минуту и токенов в сутки на сессию врача. */
  actorCallsPerMinute: 10,
  actorDailyTokens: 200_000,
  queryMaxChars: 200,
  timeoutMs: 2500,
  /**
   * Вес смысла и слов, порог и отрыв, при которых модель сама предлагает услугу (если правила не нашли).
   * Подобраны на регрессионных наборах holdout3+4 (0 ошибочных предложений), зафиксированы до слепого набора care-match.
   */
  wCos: 0.8,
  wLex: 0.2,
  proposeTau: 0.7,
  proposeMargin: 0.03,
} as const;

/**
 * Сокращения врачей → полные названия. Модель и поиск по словам видят обе формы: «ОАК» находит «Общий анализ крови».
 * Список общий для запроса и названий услуг.
 */
const EXPAND: Array<[RegExp, string]> = [
  [/(?<!\p{L})оак(?!\p{L})/gu, 'общий анализ крови'],
  [/(?<!\p{L})оам(?!\p{L})/gu, 'общий анализ мочи'],
  [/(?<!\p{L})(бхк|б\/х)(?!\p{L})/gu, 'биохимический анализ крови'],
  [/(?<!\p{L})хм[- ]?экг(?!\p{L})/gu, 'холтеровское мониторирование экг'],
  [/(?<!\p{L})эхо[- ]?кг(?!\p{L})/gu, 'эхокардиография узи сердца'],
  [/(?<!\p{L})экг(?!\p{L})/gu, 'электрокардиография экг'],
  [/(?<!\p{L})ээг(?!\p{L})/gu, 'электроэнцефалография'],
  [/(?<!\p{L})смад(?!\p{L})/gu, 'суточное мониторирование артериального давления'],
  [/(?<!\p{L})фгдс(?!\p{L})/gu, 'фиброгастродуоденоскопия гастроскопия'],
  [/(?<!\p{L})трузи(?!\p{L})/gu, 'трансректальное узи предстательной железы'],
  [/(?<!\p{L})узи(?!\p{L})/gu, 'ультразвуковое исследование узи'],
  [/(?<!\p{L})обп(?!\p{L})/gu, 'органов брюшной полости'],
  [/(?<!\p{L})омт(?!\p{L})/gu, 'органов малого таза'],
  [/(?<!\p{L})огк(?!\p{L})/gu, 'органов грудной клетки'],
  [/(?<!\p{L})ппн(?!\p{L})/gu, 'придаточных пазух носа'],
  [/(?<!\p{L})бца(?!\p{L})/gu, 'брахиоцефальных артерий'],
  [/(?<!\p{L})мрт(?!\p{L})/gu, 'магнитно-резонансная томография мрт'],
  [/(?<!\p{L})кт(?!\p{L})/gu, 'компьютерная томография кт'],
  [/(?<!\p{L})ттг(?!\p{L})/gu, 'тиреотропный гормон ттг'],
  [/(?<!\p{L})(ат[- ]?тпо|атпо)(?!\p{L})/gu, 'антитела к тиреопероксидазе'],
  [/(?<!\p{L})тпо(?!\p{L})/gu, 'тиреопероксидазе'],
  [/(?<!\p{L})срб(?!\p{L})/gu, 'с-реактивный белок'],
  [/(?<!\p{L})hba1c(?!\p{L})/gu, 'гликированный гемоглобин'],
  [/(?<!\p{L})лор(?!\p{L})/gu, 'оториноларинголог лор'],
];

export function expandForSearch(text: string): string {
  let t = normalize(stripDue(text)).slice(0, SEMANTIC_POLICY.queryMaxChars);
  for (const [re, full] of EXPAND) t = t.replace(re, full);
  return t.replace(/\s+/gu, ' ').trim();
}

/** Векторы прайса храним сжатыми до int8 (в 4 раза меньше места), сходство считаем на нормированных векторах. */
interface PackedIndex {
  model: string;
  sig: string;
  ids: number[];
  dim: number;
  /** base64 int8, построчно. */
  vecs: string;
}

const unit = (v: number[]): Float32Array => {
  let n = 0;
  for (const x of v) n += x * x;
  const k = n > 0 ? 1 / Math.sqrt(n) : 0;
  return Float32Array.from(v, (x) => x * k);
};
const toB64 = (a: Int8Array) => {
  let s = '';
  const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string) => {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Int8Array(u.buffer);
};
const pack = (rows: Float32Array[]): string => {
  const dim = rows[0]?.length ?? 0;
  const out = new Int8Array(rows.length * dim);
  rows.forEach((r, i) => r.forEach((x, j) => (out[i * dim + j] = Math.max(-127, Math.min(127, Math.round(x * 127))))));
  return toB64(out);
};
const unpack = (s: string, n: number, dim: number): Float32Array[] => {
  const raw = fromB64(s);
  return Array.from({ length: n }, (_, i) => unit(Array.from(raw.subarray(i * dim, (i + 1) * dim))));
};
const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
/** Подпись прайса: меняется, когда меняется состав или названия услуг. */
function signature(services: Service[]): string {
  let h = 2166136261;
  for (const s of [...services].sort((a, b) => a.id - b.id)) for (const ch of `${s.id}:${s.name};`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return `${services.length}:${h.toString(36)}`;
}
const estTokens = (texts: string[]) => texts.reduce((n, t) => n + Math.ceil(t.length / 3) + 2, 0);

export interface RankedService {
  serviceId: number;
  serviceName: string;
  score: number;
  cos: number | null;
  lex: number;
  /** Причина, по которой услуга не подходит к тексту рекомендации (проверки движка). Такие кандидаты не предлагаются. */
  incompatible?: string;
}

export interface SearchResult {
  items: RankedService[];
  /** semantic — с моделью; lexical — только по словам (модель выключена, недоступна или исчерпан бюджет). */
  mode: 'semantic' | 'lexical';
  /** Почему поиск без модели: показываем врачу честно. */
  fallbackReason?: string;
  modelCalls: number;
  tokens: number;
}

export interface SemanticDeps {
  /** Учёт расхода модели по дням — должен переживать перезапуск. */
  store: Store;
  /** Векторы прайса. По умолчанию — store; в облаке — отдельное хранилище в памяти, чтобы не раздувать постоянное. */
  vectorStore?: Store;
  provider: EmbeddingProvider | null;
  now: () => number;
}

/**
 * Поиск по прайсу одного филиала. Один экземпляр на шлюз: кэш векторов прайса и запросов — в памяти и в хранилище.
 */
export class SemanticSearch {
  private readonly cache = new Map<string, { ids: number[]; rows: Float32Array[] }>();
  private readonly queries = new Map<string, Float32Array>();
  private calls: number[] = [];
  private readonly actorCalls = new Map<string, number[]>();
  private readonly actorTokens = new Map<string, { day: string; tokens: number }>();
  /** Построение индекса и вектор запроса в процессе: параллельные запросы ждут одно обещание, а не зовут модель заново. */
  private readonly building = new Map<string, Promise<{ ids: number[]; rows: Float32Array[]; calls: number; tokens: number }>>();
  private readonly pendingQueries = new Map<string, Promise<{ v: Float32Array; calls: number; tokens: number }>>();

  constructor(private readonly deps: SemanticDeps) {}

  /** Можно ли звать модель для этой клиники: только тестовый стенд (синтетика) и только если провайдер подключён. */
  /** Решение пользователя 15.12: в BGE-M3 уходят только синтетические протоколы, даже на тестовом стенде. */
  static readonly REAL_PROTOCOL_OFF = 'Модель BGE-M3 работает только с синтетическими протоколами: настоящие протоколы во внешнюю модель не передаём. Работают правила и память.';

  allowed(tenant: { testStand: boolean }): string | null {
    if (!this.deps.provider) return 'Семантический поиск выключен: модель не подключена.';
    if (!tenant.testStand) return 'Семантический поиск включается только на тестовом стенде: реальные данные во внешнюю модель не передаём.';
    return null;
  }

  private day(now: number) {
    return new Date(now + 5 * 3600_000).toISOString().slice(0, 10);
  }

  /** Лимит одного пользователя: проверяется до индекса и запроса. */
  private actorBudget(actor: string | undefined, tokens: number): string | null {
    if (!actor) return null;
    const now = this.deps.now();
    const recent = (this.actorCalls.get(actor) ?? []).filter((t) => now - t < 60_000);
    this.actorCalls.set(actor, recent);
    if (recent.length >= SEMANTIC_POLICY.actorCallsPerMinute) return 'Слишком много поисков подряд — пока ищем по словам.';
    const used = this.actorTokens.get(actor);
    if (used && used.day === this.day(now) && used.tokens + tokens > SEMANTIC_POLICY.actorDailyTokens) return 'Ваш суточный лимит поиска по смыслу исчерпан — ищем по словам.';
    return null;
  }

  private actorSpend(actor: string | undefined, calls: number, tokens: number) {
    if (!actor || calls === 0) return;
    const now = this.deps.now();
    this.actorCalls.set(actor, [...(this.actorCalls.get(actor) ?? []), ...Array<number>(calls).fill(now)]);
    const d = this.day(now);
    const used = this.actorTokens.get(actor);
    this.actorTokens.set(actor, { day: d, tokens: (used && used.day === d ? used.tokens : 0) + tokens });
    if (this.actorTokens.size > 2000) this.actorTokens.delete(this.actorTokens.keys().next().value!);
  }

  private budget(tokens: number, calls = 1): string | null {
    const now = this.deps.now();
    this.calls = this.calls.filter((t) => now - t < 60_000);
    if (this.calls.length + calls > SEMANTIC_POLICY.callsPerMinute) return 'Лимит запросов к модели в минуту исчерпан — ищем по словам.';
    const day = new Date(now + 5 * 3600_000).toISOString().slice(0, 10);
    const used = this.deps.store.get<{ tokens: number; calls: number }>('aiUsage', day) ?? { tokens: 0, calls: 0 };
    if (used.tokens + tokens > SEMANTIC_POLICY.dailyTokenBudget) return 'Суточный бюджет модели исчерпан — ищем по словам.';
    return null;
  }

  /** Резерв делается до вызова модели: параллельные запросы видят уже занятый бюджет. */
  private spend(tokens: number, calls = 1) {
    const now = this.deps.now();
    for (let i = 0; i < calls; i++) this.calls.push(now);
    const day = new Date(now + 5 * 3600_000).toISOString().slice(0, 10);
    const used = this.deps.store.get<{ tokens: number; calls: number }>('aiUsage', day) ?? { tokens: 0, calls: 0 };
    this.deps.store.set('aiUsage', day, { tokens: used.tokens + tokens, calls: used.calls + calls });
  }

  private async embed(texts: string[]): Promise<number[][]> {
    const p = this.deps.provider!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), SEMANTIC_POLICY.timeoutMs);
    });
    try {
      return await Promise.race([p.embed(texts), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Векторы прайса: из памяти, из хранилища или один вызов модели на весь прайс (батчами по 100). */
  private async index(tenantId: string, branchId: number, services: Service[]): Promise<{ ids: number[]; rows: Float32Array[]; calls: number; tokens: number }> {
    const p = this.deps.provider!;
    const sig = signature(services);
    const key = `${p.model}|${tenantId}|${branchId}`;
    const mem = this.cache.get(`${key}|${sig}`);
    if (mem) return { ...mem, calls: 0, tokens: 0 };
    const stored = (this.deps.vectorStore ?? this.deps.store).get<PackedIndex>('svcVectors', key);
    if (stored && stored.sig === sig && stored.model === p.model) {
      const rows = unpack(stored.vecs, stored.ids.length, stored.dim);
      this.cache.set(`${key}|${sig}`, { ids: stored.ids, rows });
      return { ids: stored.ids, rows, calls: 0, tokens: 0 };
    }
    const inflight = this.building.get(`${key}|${sig}`);
    if (inflight) return { ...(await inflight), calls: 0, tokens: 0 };
    const texts = services.map((s) => expandForSearch(s.name));
    const tokens = estTokens(texts);
    const batches = Math.ceil(texts.length / 100);
    const over = this.budget(tokens, batches);
    if (over) throw new BudgetError(over);
    this.spend(tokens, batches);
    const job = (async () => {
      const rows: Float32Array[] = [];
      for (let i = 0; i < texts.length; i += 100) rows.push(...(await this.embed(texts.slice(i, i + 100))).map(unit));
      return { ids: services.map((s) => s.id), rows, calls: batches, tokens };
    })();
    this.building.set(`${key}|${sig}`, job);
    let built: Awaited<typeof job>;
    try {
      built = await job;
    } finally {
      this.building.delete(`${key}|${sig}`);
    }
    const { ids, rows, calls } = built;
    this.cache.set(`${key}|${sig}`, { ids, rows });
    (this.deps.vectorStore ?? this.deps.store).set<PackedIndex>('svcVectors', key, { model: p.model, sig, ids, dim: rows[0]?.length ?? 0, vecs: pack(rows) });
    return { ids, rows, calls, tokens };
  }

  private async queryVector(raw: string): Promise<{ v: Float32Array; calls: number; tokens: number }> {
    // В модель уходит только текст без персональных данных: цитата протокола может содержать ФИО, телефон или ИИН.
    const text = redact(raw).text;
    const hit = this.queries.get(text);
    if (hit) return { v: hit, calls: 0, tokens: 0 };
    const pending = this.pendingQueries.get(text);
    if (pending) return { ...(await pending), calls: 0, tokens: 0 };
    const tokens = estTokens([text]);
    const over = this.budget(tokens);
    if (over) throw new BudgetError(over);
    this.spend(tokens);
    const job = this.embed([text]).then(([v]) => ({ v: unit(v), calls: 1, tokens }));
    this.pendingQueries.set(text, job);
    let u: Float32Array;
    try {
      u = (await job).v;
    } finally {
      this.pendingQueries.delete(text);
    }
    if (this.queries.size > 500) this.queries.delete(this.queries.keys().next().value!);
    this.queries.set(text, u);
    return { v: u, calls: 1, tokens };
  }

  /**
   * Ранжирует услуги по запросу. guard — проверки движка против текста рекомендации (может вернуть причину несовместимости).
   * Несовместимые кандидаты остаются в ответе с причиной, но в конце и с пометкой: врач видит, почему их не предложили.
   */
  async search(
    tenant: { id: string; testStand: boolean },
    branchId: number,
    query: string,
    services: Service[],
    opts: { limit?: number; guard?: (s: Service) => string | null; /** сессия или врач — для лимита на пользователя */ actor?: string; /** причина не звать модель (например, протокол не синтетический) */ off?: string | null } = {},
  ): Promise<SearchResult> {
    const limit = opts.limit ?? 8;
    // Очистка до нормализации: после перевода в нижний регистр ФИО уже не распознаётся.
    query = redact(query).text;
    const q = expandForSearch(query);
    const lexOf = (s: Service) => Math.max(similarity(q, expandForSearch(s.name)), similarity(normalize(query), normalize(s.name)));
    const finish = (scored: RankedService[], mode: SearchResult['mode'], extra: Partial<SearchResult>): SearchResult => {
      for (const r of scored) {
        const s = services.find((x) => x.id === r.serviceId)!;
        const bad = opts.guard?.(s);
        if (bad) r.incompatible = bad;
      }
      scored.sort((a, b) => Number(!!a.incompatible) - Number(!!b.incompatible) || b.score - a.score);
      return { items: scored.slice(0, limit), mode, modelCalls: 0, tokens: 0, ...extra };
    };
    const lexical = (reason?: string) =>
      finish(
        services.map((s) => ({ serviceId: s.id, serviceName: s.name, score: lexOf(s), cos: null, lex: lexOf(s) })).filter((r) => r.score > 0),
        'lexical',
        reason ? { fallbackReason: reason } : {},
      );
    if (!q || services.length === 0) return lexical();
    const off = opts.off ?? this.allowed(tenant);
    if (off) return lexical(off);
    const mine = this.actorBudget(opts.actor, estTokens([q]));
    if (mine) return lexical(mine);
    try {
      const idx = await this.index(tenant.id, branchId, services);
      const qv = await this.queryVector(q);
      this.actorSpend(opts.actor, idx.calls + qv.calls, idx.tokens + qv.tokens);
      const byId = new Map(services.map((s) => [s.id, s]));
      const scored = idx.ids.flatMap((id, i) => {
        const s = byId.get(id);
        if (!s) return [];
        const cos = dot(qv.v, idx.rows[i]);
        const lex = lexOf(s);
        return [{ serviceId: id, serviceName: s.name, cos, lex, score: SEMANTIC_POLICY.wCos * cos + SEMANTIC_POLICY.wLex * lex }];
      });
      return finish(scored, 'semantic', { modelCalls: idx.calls + qv.calls, tokens: idx.tokens + qv.tokens });
    } catch (e) {
      return lexical(e instanceof BudgetError ? e.message : 'Модель сейчас недоступна — ищем по словам.');
    }
  }
}

class BudgetError extends Error {}
