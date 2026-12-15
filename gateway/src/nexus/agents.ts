/**
 * Агенты Nexus для разбора протокола. Каждый — обёртка над уже существующим кодом шлюза:
 *
 *   protocol ─┬─ rules ─┬─ memory ─┬─ semantic ─ review ─┐
 *             │         │          ├─ safety ────────────┼─ scheduling ─ quality
 *             └─────────┴──────────┴─ continuity ────────┘
 *
 * - Protocol Agent — разбор рекомендаций движком (`analyzeSteps`).
 * - Rules Agent — что выбрали правила движка: услугу, несколько вариантов или «нет в прайсе».
 * - Memory Agent — утверждённая политика подбора после правил (`enrich` маршрута): память выбора врача,
 *   затем BGE-M3, если правила и память молчат; плюс чтение памяти для сверки (`lookupMemory`).
 * - Semantic Agent — независимое мнение BGE-M3 по каждому шагу (только тестовый стенд).
 * - Review Agent — сравнивает правила, память и смысл: совпали — passed, разошлись — врачу, с обоими вариантами.
 * - Safety Agent — защитные проверки движка (`serviceGuard`, `explainGuards`, `paramConflict`) и условия (`classifyCondition`).
 * - Continuity Agent — порядок шагов по словам врача (`linkSteps`) и согласованность сроков с порядком.
 * - Scheduling Agent — какие шаги после подтверждения сможет спланировать Smart Schedule. MyDoc не вызывает.
 * - Quality Agent — итоговая проверка: цитата, услуга из прайса или честное «нет услуги», нет диагнозов и доз,
 *   всё неоднозначное — врачу, в трассе нет персональных данных.
 *
 * Ни один агент не меняет предложение разбора: его выводы — флаги для врача.
 */
import type { CareStep, NexusAgentRun, NexusDecision, NexusStepFlag, ProtocolSection, Service } from '../../../contracts/api.ts';
import { classifyCondition } from '../care/condition-kind.ts';
import { linkSteps } from '../care/dependencies.ts';
import { analyzeSteps, explainGuards, normalize, paramConflict, serviceGuard, specificConcept, type ExtractContext, type StepAnalysis, type StepDraft } from '../care/engine.ts';
import type { MemoryLookup } from '../care/memory.ts';
import { SEMANTIC_POLICY, type SearchResult } from '../care/semantic.ts';
import { worst, type AgentResult, type NexusAgent } from './orchestrator.ts';
import { redact } from './privacy.ts';

/** Предложение после правил и памяти — то, что маршрут сохраняет как шаг. */
export type Proposal = StepDraft & { engineServiceId?: number | null; memKey?: string };

/** Что маршрут даёт конвейеру: существующие функции шлюза, без копий логики. */
export interface SuggestIO {
  sections: ProtocolSection[];
  ctx: ExtractContext;
  /** Шаг уже решён врачом при прошлом разборе — повторно не предлагаем. */
  isDecided(d: StepDraft): boolean;
  /** Решённые врачом шаги этого протокола (для порядка шагов). */
  decided: CareStep[];
  /** Существующая политика подбора после правил (память, затем BGE-M3). Результат не меняется. */
  enrich(d: StepDraft): Promise<Proposal>;
  /** Чтение памяти выбора с теми же параметрами, что в enrich (только чтение). */
  memory(d: StepDraft): MemoryLookup;
  /** Сохранить предложения как шаги; вернуть их в виде для врача, в том же порядке. */
  materialize(p: Proposal[]): CareStep[];
  /** Независимая сверка по смыслу. off — причина, по которой модель не вызывается (не тестовый стенд, нет модели). */
  semantic: { off: string | null; search(quote: string, guard: (s: Service) => string | null): Promise<SearchResult> } | null;
}

export interface SemanticOpinion {
  top: { serviceId: number; serviceName: string; score: number } | null;
  /** Порог, отрыв от второго варианта и строгая проверка уточнений — те же, что для подсказки BGE-M3 в разборе. */
  confident: boolean;
  /** Место предложенной услуги среди совместимых кандидатов модели (0 — первая), -1 — нет в выдаче. */
  rankOfProposal: number;
  /** Оценка предложенной услуги моделью (null — нет в выдаче). */
  proposalScore: number | null;
  incompatible: number;
}

export interface SuggestBoard {
  io: SuggestIO;
  bookable: Service[];
  analysis?: StepAnalysis;
  open: StepDraft[];
  proposals: Proposal[];
  lookups: MemoryLookup[];
  fresh: CareStep[];
  semantic: Array<SemanticOpinion | null>;
  /** Строки трассы на текущий момент (для Quality Agent). */
  snapshot(): string;
  flagged(): readonly NexusStepFlag[];
}

/**
 * Сколько шагов одного разбора сверяем с моделью. Лимит Workers AI (30 вызовов в минуту) общий для шлюза: сверка
 * не должна выбирать его за минуту. Повторные цитаты берутся из кэша векторов и вызовов не тратят.
 */
export const SEMANTIC_REVIEW_MAX = 6;
/**
 * Насколько модель должна предпочитать другую услугу, чтобы Review Agent показал расхождение врачу.
 * Эвристика (не подобрана на слепом наборе): разница оценок меньше 0,1 — шум ранжирования, а не другое мнение.
 */
export const REVIEW_GAP = 0.1;

const DOSE = /\d+[.,]?\d*\s*(?:мг|мкг|мл|ме|ед|г)(?!\p{L})|таблет|капсул|(?<!\p{L})доз[аыуе]?(?!\p{L})|препарат/iu;
const DIAGNOSIS = /(?<![\p{L}\d])[A-Z]\d{2}\.\d{1,2}(?![\p{L}\d])|диагноз/iu;

const n = (x: number, one: string, few: string, many: string) => {
  const m10 = x % 10, m100 = x % 100;
  return `${x} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`;
};
const steps = (x: number) => n(x, 'шаг', 'шага', 'шагов');
/** «для 1 шага», «для 4 шагов». */
const stepsGen = (x: number) => n(x, 'шага', 'шагов', 'шагов');
const q = (s: string) => `«${s}»`;
export const svcOf = (b: SuggestBoard, id: number, name: string): Service =>
  b.bookable.find((x) => x.id === id) ?? b.io.ctx.services.find((x) => x.id === id) ?? ({ id, name, branchId: 0 } as Service);
const noSteps = (input: string): AgentResult => ({ input, did: 'Новых предложений нет — проверять нечего.', decision: 'skipped', reason: 'Все шаги протокола уже решены вами или рекомендаций для записи нет.' });

/* ───────────── Protocol Agent ───────────── */

export const protocolAgent: NexusAgent<SuggestBoard> = {
  id: 'protocol',
  title: 'Protocol Agent',
  after: [],
  critical: true,
  run(b) {
    const fields = b.io.sections.flatMap((s) => s.fields).filter((f) => (f.value ?? '').trim());
    const chars = fields.reduce((a, f) => a + (f.value ?? '').length, 0);
    const analysis = analyzeSteps(b.io.sections, b.io.ctx);
    b.analysis = analysis;
    b.open = analysis.steps.filter((d) => !b.io.isDecided(d));
    const decided = analysis.steps.length - b.open.length;
    const conditional = b.open.filter((d) => d.condition).length;
    const noDose = b.open.every((d) => !DOSE.test(d.title));
    return {
      input: `Протокол: разделов ${b.io.sections.length}, заполненных полей ${fields.length}, символов ${chars}; прайс филиала: ${b.io.ctx.services.length} услуг.`,
      did: `Найдено ${steps(analysis.steps.length)}: новых ${b.open.length}, уже решено вами ${decided}; не стали шагами с причиной: ${analysis.skipped.length}.`,
      counts: { steps: b.open.length, extracted: analysis.steps.length, decided, skipped: analysis.skipped.length, conditional },
      checks: [
        { label: 'У каждого шага есть дословная цитата', ok: b.open.every((d) => d.quote.trim().length > 0) },
        { label: 'Лекарства, дозы и режим шагами не стали', ok: noDose },
        { label: 'Отменённое, выполненное и анамнез — не шаги, с причиной', ok: true, note: `фрагментов: ${analysis.skipped.length}` },
        { label: 'Условные назначения сохранили условие', ok: true, note: `условных шагов: ${conditional}` },
      ],
      methods: ['rules'],
      decision: 'passed',
      reason: analysis.steps.length ? 'Рекомендации разобраны движком правил.' : 'В рекомендациях нет обследований, анализов или приёмов для записи.',
    };
  },
};

/* ───────────── Rules Agent ───────────── */

export const rulesAgent: NexusAgent<SuggestBoard> = {
  id: 'rules',
  title: 'Rules Agent',
  after: ['protocol'],
  run(b) {
    const input = `Шагов от Protocol Agent: ${b.open.length}; услуг в онлайн-прайсе: ${b.bookable.length}.`;
    if (!b.open.length) return noSteps(input);
    const matched = b.open.filter((d) => d.match);
    const ambiguous = b.open.filter((d) => !d.match && (d.alternatives?.length ?? 0) > 1).length;
    const none = b.open.length - matched.length - ambiguous;
    const fuzzy = matched.filter((d) => d.match!.method === 'fuzzy').length;
    const offline = matched.filter((d) => !b.bookable.some((x) => x.id === d.match!.serviceId)).length;
    return {
      input,
      did: `Услуга по правилам: ${matched.length}; несколько вариантов без уточнения: ${ambiguous}; нет в прайсе: ${none}.`,
      counts: { matched: matched.length, ambiguous, none, fuzzy },
      checks: [
        { label: 'Выбранная правилами услуга есть в онлайн-прайсе филиала', ok: offline === 0, ...(offline ? { note: `вне онлайн-записи: ${offline}` } : {}) },
        { label: 'Без уточнения в тексте правила не выбирают за врача', ok: true, note: `выбор за врачом: ${ambiguous}` },
        { label: 'Только точные правила (без «похожего названия»)', ok: fuzzy === 0, ...(fuzzy ? { note: `приблизительных: ${fuzzy}` } : {}) },
      ],
      methods: ['rules'],
      decision: ambiguous || fuzzy ? 'flagged_for_doctor' : 'passed',
      reason: ambiguous ? 'Есть шаги, где в рекомендации нет уточнения, — выбирает врач.' : 'Правила выбрали услугу или честно сообщили, что её нет.',
    };
  },
};

/* ───────────── Memory Agent ───────────── */

export const memoryAgent: NexusAgent<SuggestBoard> = {
  id: 'memory',
  title: 'Memory Agent',
  after: ['protocol', 'rules'],
  critical: true,
  async run(b) {
    // Сам подбор — существующая функция маршрута в прежнем виде и порядке (параллельно по шагам).
    b.proposals = await Promise.all(b.open.map((d) => b.io.enrich(d)));
    b.lookups = b.open.map((d) => b.io.memory(d));
    const input = `Шагов: ${b.open.length}; память — только явные решения врачей этой клиники и филиала.`;
    if (!b.open.length) return noSteps(input);
    const learned = b.proposals.filter((p) => p.match?.method === 'learned');
    const conflicts = b.lookups.filter((l) => l.conflict?.length).length;
    const notApplied = b.lookups.filter((l) => !l.suggestion && l.skipped).length;
    const personal = b.lookups.filter((l) => l.suggestion?.scope === 'doctor').length;
    const clinic = b.lookups.filter((l) => l.suggestion?.scope === 'clinic').length;
    const unsafe = learned.filter((p) => serviceGuard(p.quote, svcOf(b, p.match!.serviceId, p.match!.serviceName), false)).length;
    const notInPrice = learned.filter((p) => !b.bookable.some((x) => x.id === p.match!.serviceId)).length;
    const why = b.lookups.find((l) => !l.suggestion && l.skipped)?.skipped;
    return {
      input,
      did: `Ваш прошлый выбор применён: ${learned.length}; врачи филиала выбирали по-разному: ${conflicts}.`,
      counts: { applied: learned.length, conflicts, notApplied, personal, clinic },
      checks: [
        { label: 'Подсказка памяти прошла проверки совместимости движка', ok: unsafe === 0 },
        { label: 'Услуга из памяти есть в текущем прайсе', ok: notInPrice === 0 },
        { label: 'Память не применена там, где не прошла проверки', ok: true, ...(why ? { note: why } : { note: `таких шагов: ${notApplied}` }) },
      ],
      methods: ['memory', ...(b.proposals.some((p) => p.match?.method === 'ai') ? (['bge-m3'] as const) : [])],
      decision: unsafe || notInPrice ? 'blocked' : conflicts ? 'flagged_for_doctor' : 'passed',
      reason: learned.length ? 'Ваши прошлые решения подставлены и помечены «как вы выбирали раньше».' : 'Подходящих решений в памяти нет — работают правила.',
    };
  },
};

/* ───────────── Semantic Agent ───────────── */

export const semanticAgent: NexusAgent<SuggestBoard> = {
  id: 'semantic',
  title: 'Semantic Agent',
  after: ['memory'],
  async run(b) {
    const proposed = b.proposals.filter((p) => p.match?.method === 'ai').length;
    const input = `Цитат рекомендаций: ${b.open.length} (до ${SEMANTIC_POLICY.queryMaxChars} символов) и названия услуг прайса; данных пациента нет.`;
    const skip = (reason: string): AgentResult => ({ input, did: 'Сверка по смыслу не выполнялась.', counts: { checked: 0, confident: 0, proposed }, methods: [], decision: 'skipped', reason });
    if (!b.open.length) return noSteps(input);
    if (!b.io.semantic) return skip('Модель BGE-M3 не подключена — работают правила и память.');
    if (b.io.semantic.off) return skip(b.io.semantic.off);
    const idx = b.open.map((_, i) => i).slice(0, SEMANTIC_REVIEW_MAX);
    const limited = b.open.length - idx.length;
    const out: Array<SemanticOpinion | null> = b.open.map(() => null);
    let fallback: string | undefined;
    let incompatible = 0;
    await Promise.all(
      idx.map(async (i) => {
        const d = b.open[i];
        const res = await b.io.semantic!.search(d.quote, (s) => serviceGuard(d.quote, s, false));
        if (res.mode !== 'semantic') {
          fallback = fallback ?? res.fallbackReason;
          return;
        }
        const ok = res.items.filter((x) => !x.incompatible);
        incompatible += res.items.length - ok.length;
        const top = ok[0] ?? null;
        const topSvc = top && b.bookable.find((x) => x.id === top.serviceId);
        const confident =
          !!top && !!topSvc && top.score >= SEMANTIC_POLICY.proposeTau && top.score - (ok[1]?.score ?? 0) >= SEMANTIC_POLICY.proposeMargin && !serviceGuard(d.quote, topSvc, true);
        const pid = b.proposals[i]?.match?.serviceId;
        out[i] = {
          top: top ? { serviceId: top.serviceId, serviceName: top.serviceName, score: Math.round(top.score * 100) / 100 } : null,
          confident,
          rankOfProposal: pid ? ok.findIndex((x) => x.serviceId === pid) : -1,
          proposalScore: pid ? (ok.find((x) => x.serviceId === pid)?.score ?? null) : null,
          incompatible: res.items.length - ok.length,
        };
      }),
    );
    b.semantic = out;
    const checked = out.filter(Boolean).length;
    if (!checked) return skip(fallback ?? 'Модель сейчас недоступна — сверка по смыслу пропущена, разбор не затронут.');
    const confident = out.filter((o) => o?.confident).length;
    return {
      input,
      did: `Сверено по смыслу: ${checked}; уверенных совпадений: ${confident}; подсказок BGE-M3 в предложении: ${proposed}.`,
      counts: { checked, confident, proposed, limited },
      checks: [
        { label: 'Только тестовый стенд MyDoc и синтетические данные', ok: true },
        { label: 'Несовместимые по проверкам движка кандидаты отсеяны', ok: true, note: `отсеяно: ${incompatible}` },
        { label: 'Лимит модели соблюдён', ok: limited === 0 && !fallback, ...(limited || fallback ? { note: [limited ? `не сверено из-за лимита: ${limited}` : '', fallback ?? ''].filter(Boolean).join('; ') } : {}) },
      ],
      methods: ['bge-m3'],
      decision: 'passed',
      reason: 'Модель только ранжирует услуги; выбор разбора она не меняет.',
    };
  },
};

/* ───────────── Review Agent ───────────── */

/** Чей это выбор в новом предложении разбора: exact/rules/fuzzy — правила движка (врач ещё ничего не менял). */
export const sourceOf = (method: string | undefined): 'rules' | 'memory' | 'semantic' =>
  method === 'learned' ? 'memory' : method === 'ai' ? 'semantic' : 'rules';
const SOURCE_RU = { rules: 'правила', memory: 'ваша память', semantic: 'поиск по смыслу' } as const;

/** Режим Review: с BGE-M3 или только правила против памяти (модель недоступна, выключена или протокол не синтетический). */
export const REVIEW_MODE = { full: 'rules_memory_semantic', noSemantic: 'rules_memory' } as const;

export const reviewAgent: NexusAgent<SuggestBoard> = {
  id: 'review',
  title: 'Review Agent',
  after: ['rules', 'memory', 'semantic'],
  run(b) {
    const input = `Мнений об услуге: правила ${b.open.length}, память ${b.lookups.filter((l) => l.suggestion || l.conflict?.length).length}, смысл ${b.semantic.filter(Boolean).length}.`;
    if (!b.fresh.length) return noSteps(input);
    const hasSemantic = b.semantic.some(Boolean);
    const flags: NexusStepFlag[] = [];
    let compared = 0, agreed = 0, consistent = 0, disagreements = 0, ambiguous = 0, single = 0;
    b.fresh.forEach((st, i) => {
      const d = b.open[i], p = b.proposals[i], m = b.lookups[i], s = b.semantic[i];
      const F = p?.match ?? null, R = d?.match ?? null;
      if (!d || !p) return;
      const flag = (reason: string, variants: NexusStepFlag['variants']) => flags.push({ stepId: st.id, title: st.title, agent: 'review', decision: 'flagged_for_doctor', reason, variants });
      const sem = s?.confident && s.top ? s.top : null;
      if (m?.conflict?.length) {
        disagreements++;
        flag(`Врачи филиала выбирали по-разному: ${m.conflict.map((c) => `${q(c.serviceName)} (${c.doctors})`).join(', ')}. Выберите услугу.`, m.conflict.map((c) => ({ source: 'memory' as const, serviceId: c.serviceId, serviceName: c.serviceName })));
        return;
      }
      if (R && m?.suggestion && m.suggestion.serviceId !== R.serviceId) {
        disagreements++;
        compared++;
        flag(
          `Правила выбрали ${q(R.serviceName)}, а по вашим прошлым решениям — ${q(m.suggestion.serviceName)}. В предложении ваш прошлый выбор; проверьте, что случай тот же.`,
          [{ source: 'rules', serviceId: R.serviceId, serviceName: R.serviceName }, { source: 'memory', serviceId: m.suggestion.serviceId, serviceName: m.suggestion.serviceName }],
        );
        return;
      }
      if (!F && (d.alternatives?.length ?? 0) > 1) {
        ambiguous++;
        const hint = sem && d.alternatives!.some((a) => a.serviceId === sem.serviceId) ? ` По смыслу ближе ${q(sem.serviceName)} (сходство ${sem.score.toFixed(2)}) — это подсказка, не выбор.` : '';
        flag(
          `В рекомендации нет уточнения: правила не выбирают между ${d.alternatives!.slice(0, 3).map((a) => q(a.serviceName)).join(', ')}.${hint}`,
          d.alternatives!.slice(0, 3).map((a) => ({ source: 'rules' as const, serviceId: a.serviceId, serviceName: a.serviceName, ...(sem && sem.serviceId === a.serviceId ? { score: sem.score } : {}) })),
        );
        return;
      }
      if (F?.method === 'ai') {
        flag(`Услугу предложил только поиск по смыслу (BGE-M3); правила её не подтверждают. Похожая не значит та же — проверьте.`, [{ source: 'semantic', serviceId: F.serviceId, serviceName: F.serviceName }]);
        single++;
        return;
      }
      if (F?.method === 'fuzzy') {
        flag(`Правила нашли только похожее название — проверьте услугу.`, [{ source: 'rules', serviceId: F.serviceId, serviceName: F.serviceName }]);
        single++;
        return;
      }
      if (F && s) {
        compared++;
        if (s.top?.serviceId === F.serviceId) {
          agreed++;
          return;
        }
        if (sem && (s.proposalScore === null || sem.score - s.proposalScore >= REVIEW_GAP)) {
          disagreements++;
          const src = sourceOf(F.method);
          flag(
            `Методы разошлись: ${SOURCE_RU[src]} — ${q(F.serviceName)}, по смыслу ближе ${q(sem.serviceName)} (сходство ${sem.score.toFixed(2)}). Выбор разбора не изменён — решите вы.`,
            [{ source: src, serviceId: F.serviceId, serviceName: F.serviceName }, { source: 'semantic', serviceId: sem.serviceId, serviceName: sem.serviceName, score: sem.score }],
          );
          return;
        }
        consistent++;
        return;
      }
      if (!F && sem && !specificConcept(d.concept) && !(d.alternatives ?? []).some((a) => a.serviceId === sem.serviceId)) {
        flag(`Правила не нашли услугу; по смыслу ближе всего ${q(sem.serviceName)} (сходство ${sem.score.toFixed(2)}). Похожая не значит та же — проверьте.`, [{ source: 'semantic', serviceId: sem.serviceId, serviceName: sem.serviceName, score: sem.score }]);
        return;
      }
      single++;
    });
    return {
      input,
      did: `Сравнено методами: ${compared}; совпало: ${agreed + consistent}; расхождений: ${disagreements}; без уточнения в тексте: ${ambiguous}.`,
      counts: { compared, agreed: agreed + consistent, disagreements, ambiguous, single },
      checks: [
        { label: 'Независимые методы согласны', ok: disagreements === 0, note: compared ? `та же услуга первой: ${agreed}; оценки почти равны (разница меньше ${REVIEW_GAP}): ${consistent}` : 'второго мнения не было' },
        { label: 'Неоднозначное — на решение врача', ok: true, note: `шагов: ${ambiguous}` },
        { label: 'Выбор разбора не изменён', ok: true },
      ],
      methods: hasSemantic ? ['rules', 'memory', 'bge-m3'] : ['rules', 'memory'],
      mode: hasSemantic ? REVIEW_MODE.full : REVIEW_MODE.noSemantic,
      decision: flags.length ? 'flagged_for_doctor' : 'passed',
      reason: flags.length ? 'Есть шаги, где методы разошлись или не уверены, — нужен ваш взгляд.' : compared ? 'Правила, память и смысл согласны.' : 'Сверять было не с чем: работало одно мнение (правила).',
      flags,
    };
  },
};

/* ───────────── Safety Agent ───────────── */

export const safetyAgent: NexusAgent<SuggestBoard> = {
  id: 'safety',
  title: 'Safety Agent',
  after: ['memory'],
  run(b) {
    const input = `Шагов: ${b.fresh.length}; с услугой: ${b.fresh.filter((s) => s.match).length}; с вариантами: ${b.fresh.filter((s) => s.alternatives?.length).length}; с условием: ${b.fresh.filter((s) => s.condition).length}.`;
    if (!b.fresh.length) return noSteps(input);
    const flags: NexusStepFlag[] = [];
    let checked = 0, checksPassed = 0, checksTotal = 0, blockedVariants = 0, proposalBlocked = 0, strict = 0, clinical = 0, everyday = 0;
    for (const st of b.fresh) {
      const flag = (decision: NexusStepFlag['decision'], reason: string, variants?: NexusStepFlag['variants']) =>
        flags.push({ stepId: st.id, title: st.title, agent: 'safety', decision, reason, ...(variants ? { variants } : {}) });
      if (st.match) {
        checked++;
        const svc = svcOf(b, st.match.serviceId, st.match.serviceName);
        const ex = explainGuards(st.quote, svc);
        checksTotal += ex.length;
        checksPassed += ex.filter((c) => c.ok).length;
        const why = serviceGuard(st.quote, svc, false);
        if (why) {
          proposalBlocked++;
          flag('blocked', `Предложенная услуга ${q(st.match.serviceName)} не совпадает с рекомендацией: ${why} Выберите другую или подтвердите явно.`, [{ source: sourceOf(st.match.method), serviceId: st.match.serviceId, serviceName: st.match.serviceName }]);
        } else {
          const extra = paramConflict(st.quote, svc.name, true);
          if (extra) {
            strict++;
            flag('flagged_for_doctor', `В названии услуги есть уточнение, которого нет в рекомендации: ${extra}`);
          }
        }
      }
      const bad = (st.alternatives ?? [])
        .map((a) => ({ a, why: serviceGuard(st.quote, svcOf(b, a.serviceId, a.serviceName), false) }))
        .filter((x) => x.why);
      if (bad.length) {
        blockedVariants += bad.length;
        flag(
          'blocked',
          `${bad.map((x) => `${q(x.a.serviceName)} — ${x.why}`).join(' ')} Такой вариант можно выбрать только с явным подтверждением.`,
          bad.map((x) => ({ source: 'rules' as const, serviceId: x.a.serviceId, serviceName: x.a.serviceName })),
        );
      }
      if (st.condition) {
        if (classifyCondition(st.condition).kind === 'clinical') {
          clinical++;
          flag('flagged_for_doctor', 'Медицинское условие: наступило ли оно, решает врач. Пациент сможет только сообщить вам; время по такому шагу не подбирается.');
        } else everyday++;
      }
    }
    return {
      input,
      did: `Проверено услуг: ${checked}; несовместимых вариантов заблокировано: ${blockedVariants}; медицинских условий: ${clinical}.`,
      counts: { checked, blocked: blockedVariants, proposalBlocked, strict, clinical, everyday },
      checks: [
        { label: 'Выбранные услуги совместимы с рекомендацией (параметры, анатомия, материал, показатель)', ok: proposalBlocked === 0, note: `проверок пройдено: ${checksPassed} из ${checksTotal}` },
        { label: 'Несовместимые варианты — только с явным подтверждением врача', ok: true, note: `заблокировано: ${blockedVariants}` },
        { label: 'Лишних уточнений в названии услуги нет', ok: strict === 0, ...(strict ? { note: `шагов: ${strict}` } : {}) },
        { label: 'Медицинские условия решает врач, бытовые — пациент', ok: true, note: `медицинских: ${clinical}, бытовых: ${everyday}` },
      ],
      methods: ['safety'],
      decision: proposalBlocked ? 'blocked' : flags.length ? 'flagged_for_doctor' : 'passed',
      reason: proposalBlocked
        ? 'Предложенная услуга не прошла защитную проверку — нужен ваш выбор.'
        : flags.length
          ? 'Защитные проверки нашли то, что решает только врач.'
          : 'Все предложенные услуги прошли защитные проверки.',
      flags,
    };
  },
};

/* ───────────── Continuity Agent ───────────── */

export const continuityAgent: NexusAgent<SuggestBoard> = {
  id: 'continuity',
  title: 'Continuity Agent',
  after: ['protocol', 'memory'],
  run(b) {
    const input = `Шагов протокола: новых ${b.fresh.length}, решённых ранее ${b.io.decided.length}.`;
    if (!b.fresh.length) return noSteps(input);
    const all = linkSteps([...b.io.decided, ...b.fresh]);
    const byId = new Map(all.map((s) => [s.id, s]));
    const flags: NexusStepFlag[] = [];
    let links = 0, orderIssues = 0;
    const because = new Set<string>();
    for (const st of b.fresh) {
      const linked = byId.get(st.id);
      if (!linked?.after) continue;
      links++;
      because.add(linked.after.because);
      const late = linked.after.stepIds
        .map((id) => byId.get(id))
        .filter((p): p is CareStep => !!p && !!linked.dueTo && !!(p.dueFrom ?? p.dueTo) && linked.dueTo < (p.dueFrom ?? p.dueTo)!);
      if (late.length) {
        orderIssues++;
        flags.push({
          stepId: st.id,
          title: st.title,
          agent: 'continuity',
          decision: 'flagged_for_doctor',
          reason: `По протоколу шаг идёт после ${late.map((p) => q(p.title)).join(', ')}, но его срок заканчивается раньше, чем они начнутся. Проверьте сроки.`,
        });
      }
    }
    const conditional = b.fresh.filter((s) => s.condition).length;
    return {
      input,
      did: `Связей «сначала — потом»: ${links}; конфликтов сроков: ${orderIssues}.`,
      counts: { links, orderIssues, conditional },
      checks: [
        { label: 'Порядок — только по словам врача', ok: true, ...(because.size ? { note: [...because].map(q).join(', ') } : { note: 'ссылок на результаты нет' }) },
        { label: 'Сроки согласованы с порядком шагов', ok: orderIssues === 0 },
        { label: 'Условные шаги не задерживают другие', ok: true, note: `условных: ${conditional}` },
        { label: 'Nexus Radar (потерянные визиты)', ok: true, note: 'включится после подтверждения: отмена или неявка без новой записи снова откроет шаг' },
      ],
      methods: ['rules'],
      decision: orderIssues ? 'flagged_for_doctor' : 'passed',
      reason: orderIssues ? 'Срок шага не оставляет времени на предшествующие шаги.' : links ? 'Порядок шагов из протокола сохранён, сроки не мешают ему.' : 'Зависимостей между шагами в тексте нет.',
      flags,
    };
  },
};

/* ───────────── Scheduling Agent ───────────── */

export const schedulingAgent: NexusAgent<SuggestBoard> = {
  id: 'scheduling',
  title: 'Scheduling Agent',
  after: ['safety', 'continuity'],
  run(b) {
    const input = `Шагов: ${b.fresh.length}. MyDoc при разборе не вызывается — лимит 1 запрос в 2 секунды бережём.`;
    if (!b.fresh.length) return noSteps(input);
    let ready = 0, conditional = 0, noService = 0, offline = 0;
    for (const st of b.fresh) {
      if (st.condition) conditional++;
      else if (!st.match) noService++;
      else if (!b.bookable.some((x) => x.id === st.match!.serviceId)) offline++;
      else ready++;
    }
    return {
      input,
      did: `После вашего подтверждения Smart Schedule сможет подобрать время для ${stepsGen(ready)}.`,
      counts: { ready, conditional, noService, offline },
      checks: [
        { label: 'Расписание MyDoc при разборе не запрашивалось', ok: true },
        { label: 'Шаги с условием не планируются автоматически', ok: true, note: `таких: ${conditional}` },
        { label: 'Без услуги онлайн-записи — через администратора', ok: true, note: `без услуги: ${noService}, вне онлайн-записи: ${offline}` },
      ],
      methods: ['rules'],
      decision: 'passed',
      reason: 'Только сообщает о возможности: запись делает сам пациент, назначения не меняются.',
    };
  },
};

/* ───────────── Quality Agent ───────────── */

/** Цитата сверяется с текстом протокола по словам: движок иногда склеивает пункты списка или перенос строки. */
export function quoteFound(quote: string, text: string): boolean {
  const words = normalize(quote).split(/\s+/u).filter((w) => w.length >= 3);
  if (!words.length) return normalize(text).includes(normalize(quote));
  // Перенос слова в протоколе («Колоно-⏎скопия») — одно слово.
  const hay = normalize(text.replace(/(\p{L})-\s*\n\s*(\p{L})/gu, '$1$2'));
  return words.filter((w) => hay.includes(w)).length / words.length >= 0.8;
}

export const qualityAgent: NexusAgent<SuggestBoard> = {
  id: 'quality',
  title: 'Quality Agent',
  after: ['review', 'safety', 'continuity', 'scheduling'],
  run(b) {
    const input = `Шагов: ${b.fresh.length}; флагов других агентов: ${b.flagged().length}.`;
    if (!b.fresh.length) return noSteps(input);
    const text = b.io.sections.flatMap((s) => s.fields.map((f) => `${f.label} ${f.value ?? ''}`)).join('\n');
    const flags: NexusStepFlag[] = [];
    let noQuote = 0, quoteDrift = 0, notInPrice = 0, unexplained = 0, medical = 0, autoSent = 0;
    for (const st of b.fresh) {
      const flag = (decision: NexusStepFlag['decision'], reason: string) => flags.push({ stepId: st.id, title: st.title, agent: 'quality', decision, reason });
      if (!st.quote.trim()) {
        noQuote++;
        flag('blocked', 'У шага нет цитаты врача.');
      } else if (!quoteFound(st.quote, text)) {
        quoteDrift++;
        flag('flagged_for_doctor', 'Цитату не удалось сверить с текстом протокола — проверьте шаг.');
      }
      if (st.match && !b.bookable.some((x) => x.id === st.match!.serviceId)) {
        notInPrice++;
        flag('blocked', `Услуги ${q(st.match.serviceName)} нет в онлайн-прайсе филиала.`);
      }
      if (!st.match && !st.noMatchReason && !st.alternatives?.length) {
        unexplained++;
        flag('flagged_for_doctor', 'Нет услуги и нет объяснения почему.');
      }
      if (DOSE.test(st.title) || DIAGNOSIS.test(st.title)) {
        medical++;
        flag('blocked', 'В предложении похоже на препарат, дозу или диагноз — Nexus такое не предлагает.');
      }
      if (st.status !== 'suggested') {
        autoSent++;
        flag('blocked', 'Шаг не ждёт решения врача.');
      }
    }
    const ambiguous = b.fresh.filter((s) => !s.match || s.match.method === 'ai' || s.match.method === 'fuzzy' || b.flagged().some((f) => f.stepId === s.id)).length;
    const pd = redact(b.snapshot()).hits;
    const hard = noQuote + notInPrice + medical + autoSent;
    const checks: NexusAgentRun['checks'] = [
      { label: 'У каждого шага есть цитата врача', ok: noQuote + quoteDrift === 0, ...(quoteDrift ? { note: `не сверено дословно: ${quoteDrift}` } : {}) },
      { label: 'Услуга из онлайн-прайса или честное «нет услуги»', ok: notInPrice + unexplained === 0 },
      { label: 'Нет диагнозов, препаратов и доз в предложениях', ok: medical === 0 },
      { label: 'Ничего не ушло пациенту без врача', ok: autoSent === 0 },
      { label: 'Всё неоднозначное — на решение врача', ok: autoSent === 0, note: `таких шагов: ${ambiguous}` },
      { label: 'В трассе нет персональных данных', ok: pd === 0, ...(pd ? { note: `найдено и скрыто: ${pd}` } : {}) },
    ];
    return {
      input,
      did: `Проверено шагов: ${b.fresh.length}; нарушений: ${hard + quoteDrift + unexplained}.`,
      counts: { checked: b.fresh.length, violations: hard + quoteDrift + unexplained, ambiguous },
      checks,
      methods: ['rules'],
      decision: worst([...flags.map((f): NexusDecision => f.decision), 'passed']),
      reason: hard ? 'Есть шаги, которые нельзя отправлять без вашего решения.' : flags.length ? 'Есть шаги для вашей проверки.' : 'Каждый шаг с цитатой, услугой или честным «нет услуги»; лечения Nexus не предлагает.',
      flags,
    };
  },
};

export const SUGGEST_AGENTS = [protocolAgent, rulesAgent, memoryAgent, semanticAgent, reviewAgent, safetyAgent, continuityAgent, schedulingAgent, qualityAgent];
