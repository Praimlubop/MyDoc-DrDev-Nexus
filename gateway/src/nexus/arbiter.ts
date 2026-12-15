/**
 * Решения оркестратора по результатам агентов (после Review и Safety, до Quality).
 *
 * Это не вывод ещё одного агента, а координация: оркестратор читает, что вернули агенты, и по правилам ниже
 * запускает дополнительные проверки или перенаправляет флаг. Каждое решение записывается в трассу
 * (`orchestrator.decisions[]`): что увидел, что сделал, почему.
 *
 *  1. Review нашёл расхождение методов (или несколько вариантов) → оркестратор запускает Safety-проверку КАЖДОГО
 *     варианта (`serviceGuard`) и прикладывает вердикт к флагу: какой вариант безопасен. Все варианты не прошли
 *     проверку → флаг `blocked`.
 *  2. Semantic недоступен (модель не подключена, выключена для настоящих протоколов, лимит, сбой) → Review работал
 *     в режиме «правила против памяти»; это записывается явно, чтобы врач не думал, что смысл сверялся.
 *  3. Safety пометил медицинское условие → флаг направляется в «нужно решение врача» (`route: 'doctor_decision'`).
 *
 * Чего оркестратор НЕ делает: не меняет услугу, срок, условие и порядок шагов, ничего не публикует. Только пометки.
 * Тексты пишутся из фактических данных шага; персональных данных в них нет (очистка в `finish`).
 */
import type { NexusMethod, NexusOrchestratorDecision, NexusStepFlag } from '../../../contracts/api.ts';
import { explainGuards, paramConflict, serviceGuard } from '../care/engine.ts';
import { REVIEW_MODE, svcOf, type SuggestBoard } from './agents.ts';
import type { Orchestrator } from './orchestrator.ts';

const q = (s: string) => `«${s}»`;

/** Вердикт Safety для одного варианта услуги: проходит ли он защитные проверки движка для цитаты врача. */
export function safetyVerdict(quote: string, svc: ReturnType<typeof svcOf>): { safe: boolean; note?: string; passed: number; total: number } {
  const ex = explainGuards(quote, svc);
  const passed = ex.filter((c) => c.ok).length;
  const why = serviceGuard(quote, svc, false);
  if (why) return { safe: false, note: why, passed, total: ex.length };
  const extra = paramConflict(quote, svc.name, true);
  return { safe: true, ...(extra ? { note: `в названии есть уточнение, которого нет в рекомендации: ${extra}` } : {}), passed, total: ex.length };
}

const METHOD_OF_MATCH: Record<string, string> = {
  exact: 'правила, точное совпадение',
  rules: 'правила',
  fuzzy: 'правила, похожее название',
  learned: 'память выбора врача',
  ai: 'BGE-M3 (только предложение, подтверждает врач)',
};

const methodOfFlag = (f: NexusStepFlag): NexusMethod => {
  if (f.agent === 'safety') return 'safety';
  if (f.agent === 'review') {
    if (f.variants?.some((v) => v.source === 'semantic')) return 'bge-m3';
    if (f.variants?.some((v) => v.source === 'memory')) return 'memory';
  }
  return 'rules';
};

export function arbitrate(orc: Orchestrator<SuggestBoard>, b: SuggestBoard): void {
  if (!b.fresh.length) return;
  const flags = orc.flagsSoFar() as NexusStepFlag[];
  const runs = orc.runsSoFar();
  const decide = (d: NexusOrchestratorDecision) => orc.decide(d);
  const stepOf = (id: string) => b.fresh.find((s) => s.id === id);

  // 2. Semantic недоступен — Review работал на правилах и памяти.
  const sem = runs.find((r) => r.id === 'semantic');
  const review = runs.find((r) => r.id === 'review');
  if (sem?.decision === 'skipped' && review?.mode === REVIEW_MODE.noSemantic) {
    decide({
      code: 'semantic-unavailable',
      from: ['semantic', 'review'],
      action: 'Review Agent: режим «правила против памяти»',
      saw: `Semantic Agent не работал: ${sem.reason}`,
      did: 'Review сверил только правила и память врача. Второго мнения BGE-M3 нет — «методы согласны» означает согласие этих двух методов.',
      why: 'Без модели смысловое сравнение невозможно; оркестратор не подменяет его догадками.',
    });
  }

  // 1. Расхождения и неоднозначность: Safety-проверка каждого варианта.
  for (const f of flags.filter((x) => x.agent === 'review' && x.variants?.length)) {
    const st = stepOf(f.stepId);
    if (!st) continue;
    for (const v of f.variants!) {
      const r = safetyVerdict(st.quote, svcOf(b, v.serviceId, v.serviceName));
      v.safe = r.safe;
      if (r.note) v.safetyNote = r.note;
    }
    if (f.variants!.length < 2) continue;
    const ok = f.variants!.filter((v) => v.safe);
    const bad = f.variants!.filter((v) => !v.safe);
    const base = { from: ['review', 'safety'] as NexusOrchestratorDecision['from'], stepId: f.stepId, stepTitle: f.title, action: 'Safety Agent: проверка каждого варианта' };
    if (!ok.length) {
      f.decision = 'blocked';
      f.route = 'doctor_decision';
      decide({ ...base, code: 'all-unsafe', saw: `Review показал варианты ${f.variants!.map((v) => q(v.serviceName)).join(' и ')}.`, did: 'Safety проверил оба варианта: ни один не прошёл защитные проверки. Флаг повышен до «блокировано», шаг направлен врачу.', why: 'Безопасного варианта среди предложенных нет; выбрать несовместимый можно только явным подтверждением врача.' });
    } else if (bad.length) {
      decide({ ...base, code: 'review-safety', saw: `Review показал варианты ${f.variants!.map((v) => q(v.serviceName)).join(' и ')}.`, did: `Safety проверил каждый: безопасен ${ok.map((v) => q(v.serviceName)).join(', ')}; не прошёл ${bad.map((v) => `${q(v.serviceName)} (${v.safetyNote})`).join(', ')}.`, why: 'Врачу нужно знать, какой из вариантов вообще допустим; выбор остаётся за врачом.' });
    } else {
      decide({ ...base, code: 'review-safety', saw: `Review показал варианты ${f.variants!.map((v) => q(v.serviceName)).join(' и ')}.`, did: 'Safety проверил каждый: оба варианта проходят защитные проверки.', why: 'Различие не в безопасности, а в смысле услуги; решает врач.' });
    }
  }

  // 3. Медицинское условие — в «нужно решение врача».
  for (const f of flags.filter((x) => x.agent === 'safety' && x.decision === 'flagged_for_doctor' && /Медицинское условие/u.test(x.reason))) {
    f.route = 'doctor_decision';
    decide({
      code: 'clinical-route',
      from: ['safety'],
      action: 'Маршрут «нужно решение врача»',
      stepId: f.stepId,
      stepTitle: f.title,
      saw: 'Safety определил условие шага как медицинское.',
      did: 'Шаг направлен врачу: пациент сможет только сообщить о состоянии, время по шагу не подбирается.',
      why: 'Наступление медицинского условия оценивает врач, не приложение.',
    });
  }

  // Метод и «почему так» — из фактических данных каждого шага с флагом.
  const semReason = sem?.decision === 'skipped' ? sem.reason : null;
  for (const f of flags) {
    f.method = methodOfFlag(f);
    const st = stepOf(f.stepId);
    if (!st) continue;
    const i = b.fresh.findIndex((x) => x.id === f.stepId);
    const parts: string[] = [];
    if (st.match) {
      const m = verdictFor(b, st);
      parts.push(`выбрано ${q(st.match.serviceName)}: ${METHOD_OF_MATCH[st.match.method] ?? st.match.method}`);
      parts.push(`проверки совместимости: ${m.passed} из ${m.total}`);
    } else {
      parts.push(st.noMatchReason ? `услуга не выбрана: ${st.noMatchReason}` : `услуга не выбрана; вариантов для врача: ${st.alternatives?.length ?? 0}`);
    }
    const s = b.semantic[i];
    if (s?.top) parts.push(`BGE-M3: первая по смыслу ${q(s.top.serviceName)} (${s.top.score.toFixed(2)}${s.confident ? ', уверенно' : ', неуверенно'})`);
    else if (semReason) parts.push(`BGE-M3 не сверял: ${semReason}`);
    else parts.push('BGE-M3 по этому шагу ответа не дал');
    f.explain = parts.join('; ') + '.';
  }
}

function verdictFor(b: SuggestBoard, st: SuggestBoard['fresh'][number]) {
  return safetyVerdict(st.quote, svcOf(b, st.match!.serviceId, st.match!.serviceName));
}
