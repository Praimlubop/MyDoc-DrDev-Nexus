/**
 * Nexus Dependencies: порядок шагов, который врач сам написал в протоколе.
 *
 * «Повторный приём с результатами анализов» значит: сначала анализы, потом приём. Мы не делаем медицинских выводов
 * и не придумываем порядок — связываем шаги, только если врач прямо сослался на результаты, и показываем его слова.
 * Сроки не меняем: их назначает врач. Условные шаги не считаем обязательными предшественниками.
 */
import type { CareStep, CareStepKind } from '../../../contracts/api.ts';

/** Фраза врача, после которой шаг ждёт результатов других шагов. Группа — какие шаги имеются в виду. */
const TRIGGERS: Array<{ re: RegExp; kinds: CareStepKind[] }> = [
  { re: /(?:с|по|после получения|после сдачи)\s+результат\p{L}*\s+(?:всех\s+)?анализ\p{L}*(?:\s+и\s+(?:узи|обследовани\p{L}*|исследовани\p{L}*))?/iu, kinds: ['lab'] },
  { re: /(?:с|по|после получения)\s+результат\p{L}*\s+(?:узи|обследовани\p{L}*|исследовани\p{L}*)(?:\s+и\s+анализ\p{L}*)?/iu, kinds: ['diagnostic'] },
  { re: /после\s+(?:сдачи\s+)?анализ\p{L}*/iu, kinds: ['lab'] },
  { re: /после\s+(?:проведения\s+)?(?:узи|обследовани\p{L}*)/iu, kinds: ['diagnostic'] },
  { re: /(?:с|по)\s+результат\p{L}*(?!\s+\p{L})/iu, kinds: ['lab', 'diagnostic'] },
];

/** Какие виды шагов могут ждать других: приёмы и консультации. Анализ не «ждёт» другой анализ. */
const DEPENDENT: CareStepKind[] = ['follow_up', 'specialist'];

export function linkSteps<T extends CareStep>(steps: T[]): T[] {
  const byProtocol = new Map<string, T[]>();
  for (const s of steps) byProtocol.set(s.protocolId, [...(byProtocol.get(s.protocolId) ?? []), s]);
  return steps.map((s) => {
    if (!DEPENDENT.includes(s.kind) || s.status === 'dismissed') return s;
    const hit = findTrigger(s.quote);
    if (!hit) return s;
    // «Анализов и УЗИ» — оба вида.
    const kinds = new Set<CareStepKind>(hit.kinds);
    if (/узи|обследовани|исследовани/iu.test(hit.phrase)) kinds.add('diagnostic');
    if (/анализ/iu.test(hit.phrase)) kinds.add('lab');
    const before = (byProtocol.get(s.protocolId) ?? []).filter(
      (x) => x.id !== s.id && kinds.has(x.kind) && !x.condition && x.status !== 'dismissed',
    );
    if (!before.length) return s;
    return { ...s, after: { stepIds: before.map((x) => x.id), titles: before.map((x) => x.title), because: hit.phrase } };
  });
}

function findTrigger(quote: string): { phrase: string; kinds: CareStepKind[] } | null {
  for (const t of TRIGGERS) {
    const m = quote.match(t.re);
    if (m) return { phrase: m[0].trim(), kinds: t.kinds };
  }
  return null;
}
