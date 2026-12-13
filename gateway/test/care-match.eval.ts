/**
 * Сравнение вариантов Nexus Intelligence на подборе услуги: правила / + память / + семантика / гибрид.
 *
 * Каждый случай — одна рекомендация врача. Случаи идут по порядку времени: память учится только на прошлых случаях
 * (предиктивная оценка: случай сначала оценивается, потом «врач» исправляет выбор, и это попадает в память).
 * Врач в симуляции действует как в приложении: если предложенная услуга не та, выбирает эталонную; если предложила
 * память и угадала — подтверждает. При неоднозначности и отсутствии услуги в памяти ничего не записывается.
 *
 * Семантика (BGE-M3) получает функцию embed с кэшем: в оценке модель вызывается один раз на уникальный текст.
 */
import type { ProtocolSection, Service } from '../../contracts/api.ts';
import { extractSteps, specificConcept, type StepDraft } from '../src/care/engine.ts';
import { lookupMemory, memoryKey, recordChoice, type MemoryActor } from '../src/care/memory.ts';
import { expandForSearch } from '../src/care/semantic.ts';
import { similarity, normalize } from '../src/care/engine.ts';
import { Store } from '../src/core/store.ts';

export interface EvalCase {
  id: string;
  category: string;
  doctorId: number;
  text: string;
  kind: 'follow_up' | 'diagnostic' | 'lab' | 'specialist';
  gold: number | null;
  acceptable?: number[];
  ambiguous?: number[];
}

export type Variant = 'rules' | 'memory' | 'semantic' | 'hybrid';

export interface EvalOptions {
  price: Service[];
  branchId: number;
  /** Векторы по тексту (нормированные). null — семантика недоступна, варианты с ней откатываются к словам. */
  vec: ((text: string) => Float32Array) | null;
  /** Проверки совместимости движка: причина или null. */
  guard: (text: string, s: Service, strict: boolean) => string | null;
  /** Порог итоговой оценки и отрыв от второго кандидата, при которых семантика сама предлагает услугу. */
  tau: number;
  margin: number;
  wCos: number;
  specialty?: string;
  specialtyOf?: (doctorId: number) => string;
}

export interface CaseResult {
  id: string;
  category: string;
  top1: number | null;
  candidates: number[];
  source: 'rules' | 'memory' | 'semantic' | 'none';
  outcome: 'correct' | 'refused_ok' | 'ambiguous_ok' | 'wrong_service' | 'false_when_none' | 'missed' | 'ambiguous_bad';
}

const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

function engineStep(c: EvalCase, o: EvalOptions): StepDraft | null {
  const sections: ProtocolSection[] = [{ order: 1, title: 'Рекомендации', fields: [{ key: '1', label: '', type: 'textarea', required: false, value: c.text }] }];
  const steps = extractSteps(sections, { date: '2030-01-05', title: 'Приём', specialty: o.specialtyOf?.(c.doctorId) ?? o.specialty ?? 'терапевт', services: o.price });
  return steps.find((s) => s.kind === c.kind) ?? steps[0] ?? null;
}

/** Ранжирование прайса по тексту: смысл + слова, несовместимые с текстом (guard) — исключены. */
export function rank(text: string, o: EvalOptions): Array<{ id: number; score: number }> {
  const q = expandForSearch(text);
  const qv = o.vec ? o.vec(q) : null;
  return o.price
    .filter((s) => !o.guard(text, s, false))
    .map((s) => {
      const name = expandForSearch(s.name);
      const lex = Math.max(similarity(q, name), similarity(normalize(text), normalize(s.name)));
      const cos = qv && o.vec ? dot(qv, o.vec(name)) : 0;
      return { id: s.id, score: qv ? o.wCos * cos + (1 - o.wCos) * lex : lex };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
}

export function evaluateMatch(cases: EvalCase[], variant: Variant, o: EvalOptions): { results: CaseResult[]; summary: Record<string, number | string> } {
  const store = new Store();
  const results: CaseResult[] = [];
  const useMemory = variant === 'memory' || variant === 'hybrid';
  const useSemantic = variant === 'semantic' || variant === 'hybrid';
  const T0 = Date.parse('2030-01-05T04:00:00Z');
  cases.forEach((c, i) => {
    const step = engineStep(c, o);
    const actor: MemoryActor = { tenantId: 'eval', branchId: o.branchId, doctorId: c.doctorId };
    const key = memoryKey(c.kind, step?.concept ?? '', step?.quote ?? c.text);
    let top1: number | null = step?.match?.serviceId ?? null;
    let source: CaseResult['source'] = top1 !== null ? 'rules' : 'none';
    const cand: number[] = [];
    const push = (id: number | null | undefined) => {
      if (id != null && !cand.includes(id)) cand.push(id);
    };
    let memoryHit = false;
    if (useMemory) {
      const m = lookupMemory(store, actor, key, o.price, (s) => o.guard(c.text, s, false), T0 + i * 60_000, {
        quote: step?.quote ?? c.text,
        engineServiceId: step?.match?.serviceId ?? null,
        alternatives: (step?.alternatives ?? []).map((a) => a.serviceId),
      });
      if (m.suggestion) {
        top1 = m.suggestion.serviceId;
        source = 'memory';
        memoryHit = true;
      }
      for (const x of m.conflict ?? []) push(x.serviceId);
    }
    push(top1);
    push(step?.match?.serviceId);
    for (const a of step?.alternatives ?? []) push(a.serviceId);
    const engineRefusedAmbiguity = !step?.match && (step?.alternatives?.length ?? 0) > 1;
    if (useSemantic) {
      const r = rank(step?.quote ?? c.text, o);
      // Без модели поиск по словам только сортирует варианты: самостоятельно предлагать услугу может лишь смысловая модель.
      if (o.vec && top1 === null && !engineRefusedAmbiguity && !specificConcept(step?.concept ?? '') && r.length > 0) {
        const second = r[1]?.score ?? 0;
        const top = o.price.find((s) => s.id === r[0].id)!;
        // Сама предлагать услугу семантика может только при строгой проверке: уточнение в названии, которого нет в тексте, не угадываем.
        if (r[0].score >= o.tau && r[0].score - second >= o.margin && !o.guard(step?.quote ?? c.text, top, true)) {
          top1 = r[0].id;
          source = 'semantic';
          cand.unshift(r[0].id);
        }
      }
      for (const x of r.slice(0, 5)) push(x.id);
    }
    const candidates = [...new Set(cand)];
    const okIds = c.gold !== null ? [c.gold, ...(c.acceptable ?? [])] : [];
    let outcome: CaseResult['outcome'];
    if (c.ambiguous?.length) outcome = top1 === null && c.ambiguous.every((id) => candidates.includes(id)) ? 'ambiguous_ok' : top1 === null ? 'ambiguous_bad' : 'wrong_service';
    else if (c.gold === null) outcome = top1 === null ? 'refused_ok' : 'false_when_none';
    else if (top1 !== null && okIds.includes(top1)) outcome = 'correct';
    else if (top1 === null) outcome = 'missed';
    else outcome = 'wrong_service';
    results.push({ id: c.id, category: c.category, top1, candidates, source, outcome });

    // Врач в приложении: исправил — память запомнила; подтвердил предложение памяти — тоже.
    if (useMemory && c.gold !== null && !c.ambiguous?.length) {
      const name = o.price.find((s) => s.id === c.gold)?.name ?? '';
      if (top1 !== c.gold) recordChoice(store, actor, key, { at: new Date(T0 + i * 60_000 + 30_000).toISOString(), serviceId: c.gold, serviceName: name, quote: c.text, action: 'chosen' });
      else if (memoryHit) recordChoice(store, actor, key, { at: new Date(T0 + i * 60_000 + 30_000).toISOString(), serviceId: c.gold, serviceName: name, quote: c.text, action: 'accepted' });
    }
  });

  const withGold = cases.filter((c) => c.gold !== null && !c.ambiguous?.length);
  const n = (f: (r: CaseResult, c: EvalCase) => boolean) => results.filter((r, i) => f(r, cases[i])).length;
  const rAt = (k: number) => n((r, c) => c.gold !== null && !c.ambiguous?.length && [c.gold, ...(c.acceptable ?? [])].some((id) => r.candidates.slice(0, k).includes(id)));
  const none = cases.filter((c) => c.gold === null && !c.ambiguous?.length).length;
  const amb = cases.filter((c) => c.ambiguous?.length).length;
  const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}% (${a}/${b})` : '—');
  const wrong = n((r) => r.outcome === 'wrong_service');
  const falseNone = n((r) => r.outcome === 'false_when_none');
  return {
    results,
    summary: {
      variant,
      top1: pct(n((r) => r.outcome === 'correct'), withGold.length),
      recall3: pct(rAt(3), withGold.length),
      recall5: pct(rAt(5), withGold.length),
      refusedWhenNone: pct(n((r) => r.outcome === 'refused_ok'), none),
      ambiguousRefused: pct(n((r) => r.outcome === 'ambiguous_ok'), amb),
      dangerous: pct(wrong + falseNone, results.filter((r) => r.top1 !== null).length),
      wrongService: wrong,
      falseWhenNone: falseNone,
      bySource: ['rules', 'memory', 'semantic'].map((s) => `${s}:${n((r) => r.source === s)}/${n((r) => r.source === s && r.outcome === 'correct')}`).join(' '),
    },
  };
}
