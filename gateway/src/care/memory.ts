/**
 * Память выбора врача: какую услугу прайса врач сам выбрал для рекомендации определённого вида.
 *
 * Это не обучение нейросети и не статистика по всем подряд. В память попадает только явное действие врача:
 * он выбрал услугу сам («Другая услуга», выбор из вариантов) или подтвердил услугу, которую предложила память.
 * Согласие с обычным предложением движка ничего не добавляет: иначе память копила бы ошибки движка.
 *
 * Правила:
 * - Личная память врача — его последний выбор для такой рекомендации. Действует только для него.
 * - Общая память клиники — когда минимум два разных врача филиала выбрали одну и ту же услугу и никто из врачей
 *   последним выбором не выбрал другую. Один врач, сколько бы раз ни повторил выбор, правило для всех не создаёт.
 * - Расхождение врачей — конфликт: память ничего не выбирает и показывает варианты.
 * - Изоляция: ключ — клиника (tenant) и филиал из сессии и протокола; врач — из сессии. Чужое не видно.
 * - Общие демо-аккаунты: выбор сохраняется в «песочнице» своей сессии. Его видит только эта сессия, в память клиники
 *   он не идёт и исчезает вместе с сессией. Так эксперты видят, как работает память, но не меняют её друг другу.
 * - Услуга должна быть в текущем прайсе филиала и пройти те же проверки совместимости, что и предложение движка
 *   (анатомия, материал, возбудитель, тип процедуры). Память не обходит ограничения движка.
 * - Врач может забыть свой выбор; тогда его голос уходит и из памяти клиники. История событий сохраняется.
 */
import type { CareStepKind, Service } from '../../../contracts/api.ts';
import type { Store } from '../core/store.ts';
import { normalize, stripDue } from './engine.ts';

export const MEMORY_POLICY = {
  /** Сколько разных врачей должно совпасть в выборе, чтобы он стал общим для филиала. */
  clinicMinDoctors: 2,
  /** Сколько последних событий храним на одну рекомендацию. */
  historyCap: 40,
  /** События старше этого срока не учитываются и удаляются. */
  ttlDays: 365,
} as const;

const COL = 'careMemory';

export interface MemoryChoice {
  at: string;
  doctorId: number;
  serviceId: number;
  serviceName: string;
  /** Цитата из протокола, на которой врач сделал выбор, — для объяснения и истории. */
  quote: string;
  /** chosen — врач выбрал сам; accepted — подтвердил предложение памяти; forgot — попросил забыть свой выбор. */
  action: 'chosen' | 'accepted' | 'forgot';
  /** Сессия общего демо-аккаунта. */
  sandbox?: string;
}

interface Bucket {
  tenantId: string;
  branchId: number;
  key: string;
  choices: MemoryChoice[];
}

export interface MemoryActor {
  tenantId: string;
  branchId: number;
  doctorId: number;
  /** sid сессии общего демо-аккаунта; для обычного врача не задан. */
  sandbox?: string;
}

export interface MemorySuggestion {
  serviceId: number;
  serviceName: string;
  scope: 'doctor' | 'clinic';
  /** doctor — сколько раз подряд врач выбирал эту услугу; clinic — сколько врачей её выбрали. */
  count: number;
  lastAt: string;
  confidence: number;
  reason: string;
}

export interface MemoryLookup {
  suggestion: MemorySuggestion | null;
  /** Врачи филиала выбирали разные услуги. */
  conflict?: Array<{ serviceId: number; serviceName: string; doctors: number }>;
  /** Почему память есть, но не применена: услуги нет в прайсе или она не совместима с рекомендацией. */
  skipped?: string;
}

/**
 * Уточнения, которые меняют услугу: анатомия, материал, возрастная группа, контраст, седация, доступ.
 * «МРТ коленного сустава» и «МРТ головного мозга» — разные ключи памяти, «ОАК» и «общий анализ крови» — один (по концепту движка).
 */
const QUALIFIER =
  /^(головн|мозг|шейн|грудн|поясн|крестц|копчик|позвон|сустав|колен|тазобедр|голеностоп|плеч|локт|кист|стоп|бедр|голен|брюшн|почк|почек|почеч|печен|желчн|щитов|паращит|таз|малого|молочн|вен|артер|сосуд|аорт|нижн|верхн|конечн|пазух|нос|ух|сердц|легк|легоч|простат|предстат|мочев|надпоч|лимф|слюн|мягк|кож|мошон|яичк|матк|яичн|плевр|трахе|бронх|кишеч|желуд|пищев|поджел|селез|кров|моч|кал|мокрот|зев|глотк|уретр|цервик|влагал|флор|впч|цитол|гриб|бактер|хламид|гонор|трихом|кандид|гельмин|лямбл|детск|контраст|цдк|доппл|седац|наркоз|трансвагин|трансабдом|трансректал|онлайн|дом)/u;

/** Ключ памяти: вид шага, концепт движка и уточнения из цитаты. Без цифр, сроков и общих слов. */
export function memoryKey(kind: CareStepKind, concept: string, quote: string): string {
  const words = normalize(stripDue(quote)).split(/[\s,.;:()/-]+/u).filter(Boolean);
  // «без седации» и «под седацией» — разные ключи: отрицание входит в уточнение.
  const qual = [...new Set(words.flatMap((w, i) => (QUALIFIER.test(w) ? [(/^(без|не|нет|кроме)$/u.test(words[i - 1] ?? "") ? "-" : "") + w.slice(0, 6)] : [])))].sort();
  // Группа анализов вне прайса и шаги без концепта различаются только текстом.
  const generic = concept === 'lab_group' || concept === '' || concept.startsWith('unknown');
  const core = generic ? [...new Set(words.filter((w) => w.length >= 3).map((w) => w.slice(0, 6)))].sort().join(' ') : concept;
  const key = `${kind}|${core}|${qual.join(' ')}`;
  // Длинная цитата — короткий ключ: «забыть» принимает ключ до 300 символов.
  return key.length <= 160 ? key : `${kind}|h:${fnv(key)}`;
}

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0') + s.length.toString(16);
}

const bucketId = (a: { tenantId: string; branchId: number }, key: string) => `${a.tenantId}|${a.branchId}|${key}`;

/** Что предложил движок для этой рекомендации: память работает только в его рамках. */
export interface MemoryContext {
  /** Цитата рекомендации, для которой ищем. */
  quote: string;
  /** Услуга, которую уверенно выбрал движок, или null. */
  engineServiceId: number | null;
  /** Варианты, среди которых движок не смог выбрать сам. */
  alternatives: number[];
}

/** Смысловые слова цитаты без сроков, цифр и служебных слов: «ОАК через 2 недели» → «оак». */
const FILLER = /^(сдать|сделать|пройти|провести|выполнить|повторить|повторно|контроль\p{L}*|анализ|анализы|кровь|крови|через|после|до|на|в|по|и|с|у|к|о|консультац\p{L}*|при\p{L}*|рекоменд\p{L}*|назнач\p{L}*|направ\p{L}*|исследован\p{L}*)$/u;
export function wordingOf(quote: string): string {
  return [...new Set(normalize(stripDue(quote)).split(/[\s,.;:()/-]+/u).filter((w) => w.length >= 2 && !/^\d/u.test(w) && !FILLER.test(w)).map((w) => w.slice(0, 5)))].sort().join(" ");
}
const sharesWord = (a: string, b: string) => {
  const x = new Set(wordingOf(a).split(" ").filter(Boolean));
  return wordingOf(b).split(" ").some((w) => w && x.has(w));
};

/**
 * Можно ли применить запомненный выбор в этом контексте. Память — уточнение решения движка, а не его замена:
 * - движок уверенно выбрал услугу — память может заменить её, только если врач тогда писал теми же словами;
 * - движок сомневается между вариантами — память выбирает только среди них (или при тех же словах);
 * - движок ничего не нашёл — память предлагает только услугу, у которой есть общие слова с рекомендацией (или те же слова).
 * Так выбор врача для «ферритина» не попадёт в «липидограмму», а выбор для «ХМ-ЭКГ» — в «ЭКГ».
 */
function eligible(c: MemoryChoice, ctx: MemoryContext | undefined): boolean {
  if (!ctx || c.action === "forgot") return true;
  if (wordingOf(c.quote) === wordingOf(ctx.quote)) return true;
  if (ctx.engineServiceId !== null) return false;
  if (ctx.alternatives.length) return ctx.alternatives.includes(c.serviceId);
  return sharesWord(ctx.quote, c.serviceName);
}

/** Записывает явное действие врача. Только после проверки прав и только для своего филиала (это делает маршрут). */
export function recordChoice(store: Store, actor: MemoryActor, key: string, c: Omit<MemoryChoice, 'doctorId' | 'sandbox'>): void {
  const id = bucketId(actor, key);
  const b = store.get<Bucket>(COL, id) ?? { tenantId: actor.tenantId, branchId: actor.branchId, key, choices: [] };
  b.choices.push({ ...c, doctorId: actor.doctorId, ...(actor.sandbox ? { sandbox: actor.sandbox } : {}) });
  if (b.choices.length > MEMORY_POLICY.historyCap) b.choices = b.choices.slice(-MEMORY_POLICY.historyCap);
  store.set(COL, id, b);
}

/** Врач забывает свой выбор для этой рекомендации: событие остаётся в истории, голос врача уходит. */
export function forgetChoice(store: Store, actor: MemoryActor, key: string, nowIso: string): boolean {
  const b = store.get<Bucket>(COL, bucketId(actor, key));
  if (!b || !b.choices.some((c) => c.doctorId === actor.doctorId && (c.sandbox ?? null) === (actor.sandbox ?? null))) return false;
  recordChoice(store, actor, key, { at: nowIso, serviceId: 0, serviceName: '', quote: '', action: 'forgot' });
  return true;
}

/** Последний действующий выбор врача и сколько раз подряд он выбирал эту услугу. */
function latestOf(choices: MemoryChoice[]): { last: MemoryChoice; streak: number; previous?: MemoryChoice } | null {
  let last: MemoryChoice | null = null;
  let streak = 0;
  let previous: MemoryChoice | undefined;
  for (const c of choices) {
    if (c.action === 'forgot') {
      last = null;
      streak = 0;
      previous = undefined;
      continue;
    }
    if (last && last.serviceId === c.serviceId) streak++;
    else {
      if (last) previous = last;
      streak = 1;
    }
    last = c;
  }
  return last ? { last, streak, previous } : null;
}

const fresh = (c: MemoryChoice, nowMs: number) => nowMs - Date.parse(c.at) <= MEMORY_POLICY.ttlDays * 86400_000;
const dm = (iso: string) => {
  const d = new Date(Date.parse(iso) + 5 * 3600_000);
  return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const times = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'раз' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'раза' : 'раз');
const docs = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'врач' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'врача' : 'врачей');

/**
 * Что помнит память для рекомендации. guard — те же проверки совместимости, что у движка:
 * вернёт причину, если услуга не подходит к тексту рекомендации, иначе null.
 */
export function lookupMemory(
  store: Store,
  actor: MemoryActor,
  key: string,
  services: Service[],
  guard: (service: Service) => string | null,
  nowMs: number,
  ctx?: MemoryContext,
): MemoryLookup {
  const b = store.get<Bucket>(COL, bucketId(actor, key));
  if (!b) return { suggestion: null };
  const live = b.choices.filter((c) => fresh(c, nowMs) && eligible(c, ctx));
  const inPrice = new Map(services.map((s) => [s.id, s]));
  const check = (id: number, name: string): { svc: Service | null; why?: string } => {
    const svc = inPrice.get(id);
    if (!svc) return { svc: null, why: `Услуги «${name}» больше нет в прайсе филиала — память не применена.` };
    const bad = guard(svc);
    return bad ? { svc: null, why: `Память не применена: «${svc.name}» — ${bad}` } : { svc };
  };

  // 1. Личный выбор врача (в демо — только выбор этой сессии).
  const mine = latestOf(live.filter((c) => c.doctorId === actor.doctorId && (c.sandbox ?? null) === (actor.sandbox ?? null)));
  let skipped: string | undefined;
  if (mine) {
    const { svc, why } = check(mine.last.serviceId, mine.last.serviceName);
    if (svc) {
      const before = mine.previous && mine.previous.serviceId !== svc.id ? ` Раньше вы выбирали «${mine.previous.serviceName}».` : '';
      return {
        suggestion: {
          serviceId: svc.id,
          serviceName: svc.name,
          scope: 'doctor',
          count: mine.streak,
          lastAt: mine.last.at,
          confidence: Math.min(0.9, 0.7 + 0.05 * mine.streak),
          reason: `Вы выбирали эту услугу для такой рекомендации ${mine.streak} ${times(mine.streak)}, последний — ${dm(mine.last.at)}.${before}`,
        },
      };
    }
    skipped = why;
  }

  // 2. Общая память филиала: последний выбор каждого врача, без демо-песочниц.
  const byDoctor = new Map<number, MemoryChoice[]>();
  for (const c of live) if (!c.sandbox) byDoctor.set(c.doctorId, [...(byDoctor.get(c.doctorId) ?? []), c]);
  const votes = new Map<number, { name: string; doctors: number; lastAt: string }>();
  for (const list of byDoctor.values()) {
    const l = latestOf(list);
    if (!l) continue;
    const v = votes.get(l.last.serviceId) ?? { name: l.last.serviceName, doctors: 0, lastAt: l.last.at };
    v.doctors++;
    if (l.last.at > v.lastAt) v.lastAt = l.last.at;
    votes.set(l.last.serviceId, v);
  }
  // Голоса за услугу, которой нет в прайсе или которая не совместима с рекомендацией, не считаются ни для подсказки, ни для конфликта.
  const valid = [...votes].filter(([id, v]) => {
    const r = check(id, v.name);
    if (!r.svc) skipped = skipped ?? r.why;
    return !!r.svc;
  });
  if (valid.length > 1) {
    return {
      suggestion: null,
      conflict: valid.map(([serviceId, v]) => ({ serviceId, serviceName: inPrice.get(serviceId)!.name, doctors: v.doctors })).sort((a, b) => b.doctors - a.doctors),
      skipped,
    };
  }
  const [only] = valid;
  if (only && only[1].doctors >= MEMORY_POLICY.clinicMinDoctors) {
    const { svc, why } = check(only[0], only[1].name);
    if (svc) {
      const n = only[1].doctors;
      return {
        suggestion: {
          serviceId: svc.id,
          serviceName: svc.name,
          scope: 'clinic',
          count: n,
          lastAt: only[1].lastAt,
          confidence: Math.min(0.9, 0.75 + 0.05 * n),
          reason: `Эту услугу для такой рекомендации выбрали ${n} ${docs(n)} филиала, последний раз — ${dm(only[1].lastAt)}.`,
        },
        skipped,
      };
    }
    skipped = skipped ?? why;
  }
  return { suggestion: null, skipped };
}

export interface MemoryEntryView {
  key: string;
  serviceId: number;
  serviceName: string;
  quote: string;
  count: number;
  lastAt: string;
  /** Совпадает ли выбор врача с общей памятью филиала. */
  clinic: 'agrees' | 'conflict' | 'personal_only';
}

/** Личная память врача для экрана «Мои соответствия»: что помнится, на какой цитате и как соотносится с филиалом. */
export function listMemory(store: Store, actor: MemoryActor, nowMs: number): MemoryEntryView[] {
  const out: MemoryEntryView[] = [];
  for (const b of store.values<Bucket>(COL)) {
    if (b.tenantId !== actor.tenantId || b.branchId !== actor.branchId) continue;
    const live = b.choices.filter((c) => fresh(c, nowMs));
    const mine = latestOf(live.filter((c) => c.doctorId === actor.doctorId && (c.sandbox ?? null) === (actor.sandbox ?? null)));
    if (!mine) continue;
    const others = new Set<number>();
    let agree = 0;
    const byDoctor = new Map<number, MemoryChoice[]>();
    for (const c of live) if (!c.sandbox && c.doctorId !== actor.doctorId) byDoctor.set(c.doctorId, [...(byDoctor.get(c.doctorId) ?? []), c]);
    for (const [d, list] of byDoctor) {
      const l = latestOf(list);
      if (!l) continue;
      if (l.last.serviceId === mine.last.serviceId) agree++;
      else others.add(d);
    }
    out.push({
      key: b.key,
      serviceId: mine.last.serviceId,
      serviceName: mine.last.serviceName,
      quote: mine.last.quote,
      count: mine.streak,
      lastAt: mine.last.at,
      clinic: others.size > 0 ? 'conflict' : agree > 0 && !actor.sandbox ? 'agrees' : 'personal_only',
    });
  }
  return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/** Очистка: события старше срока и песочницы закончившихся демо-сессий. */
export function pruneMemory(store: Store, nowMs: number, sessionAlive: (sid: string) => boolean): number {
  let n = 0;
  for (const b of store.values<Bucket>(COL)) {
    const keep = b.choices.filter((c) => fresh(c, nowMs) && (!c.sandbox || sessionAlive(c.sandbox)));
    if (keep.length === b.choices.length) continue;
    n += b.choices.length - keep.length;
    const id = bucketId(b, b.key);
    if (keep.length) store.set(COL, id, { ...b, choices: keep });
    else store.delete(COL, id);
  }
  return n;
}
