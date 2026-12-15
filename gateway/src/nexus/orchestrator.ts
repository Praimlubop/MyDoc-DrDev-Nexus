/**
 * Nexus Intelligence Orchestrator: выполняет агентов по графу и пишет трассу фактически выполненной работы.
 *
 * Агент — обёртка над существующим кодом шлюза (`{ id, title, after, run(board) }`). Оркестратор:
 * - запускает агентов в порядке графа: агент стартует, когда отработали все, от чьих результатов он зависит;
 * - для каждого агента пишет: что получил (кратко, только счётчики), что сделал, какие проверки прошли,
 *   сколько занял, решение (`passed` / `flagged_for_doctor` / `blocked` / `skipped`) и причину;
 * - изолирует сбои: ошибка некритичного агента даёт `skipped` с причиной, разбор протокола не падает.
 *   Критичные агенты (их работа — сам разбор) пробрасывают ошибку дальше: поведение как без оркестратора;
 * - перед выдачей очищает трассу от персональных данных (`privacy.ts`).
 *
 * Координация: после агентов проверки оркестратор читает их результаты и принимает решения (arbiter.ts):
 * запускает Safety-проверку обоих вариантов при расхождении, отмечает режим «правила и память» без BGE-M3,
 * направляет медицинские условия врачу. Каждое решение — запись в трассе (что увидел, что сделал, почему).
 * Решения касаются только пометок для врача; предложение разбора оркестратор не меняет.
 */
import type { NexusAgentId, NexusAgentRun, NexusDecision, NexusMethod, NexusOrchestratorDecision, NexusStepFlag, NexusTrace } from '../../../contracts/api.ts';
import { redactDeep } from './privacy.ts';

export const ORCHESTRATOR_VERSION = 'nexus-orchestrator-2';

/** Итог работы агента: всё, кроме служебных полей, которые заполняет оркестратор. */
export interface AgentResult {
  input: string;
  did: string;
  counts?: Record<string, number>;
  checks?: NexusAgentRun['checks'];
  decision: NexusDecision;
  reason: string;
  /** Какие методы фактически отработали. */
  methods?: NexusMethod[];
  /** Режим работы, если зависит от доступности методов. */
  mode?: string;
  /** Шаги, по которым агент просит решения врача. */
  flags?: NexusStepFlag[];
}

export interface NexusAgent<B> {
  id: NexusAgentId;
  title: string;
  /** От чьих результатов зависит агент. */
  after: NexusAgentId[];
  /** Работа агента — часть самого разбора: ошибку не глушим, чтобы разбор вёл себя как раньше. */
  critical?: boolean;
  run(board: B): AgentResult | Promise<AgentResult>;
}

/** Порядок выполнения по графу: агент — после всех своих зависимостей; при равенстве — порядок объявления. */
export function planOrder<B>(agents: NexusAgent<B>[], done: ReadonlySet<NexusAgentId> = new Set()): NexusAgent<B>[] {
  const ids = new Set(agents.map((a) => a.id));
  const out: NexusAgent<B>[] = [];
  const ready = new Set(done);
  const left = [...agents];
  while (left.length) {
    const i = left.findIndex((a) => a.after.every((d) => ready.has(d) || !ids.has(d)));
    if (i < 0) throw new Error(`Nexus: цикл в графе агентов (${left.map((a) => a.id).join(', ')})`);
    const [a] = left.splice(i, 1);
    out.push(a);
    ready.add(a.id);
  }
  return out;
}

export class Orchestrator<B> {
  private readonly runs: NexusAgentRun[] = [];
  private readonly flags: NexusStepFlag[] = [];
  private readonly decisions: NexusOrchestratorDecision[] = [];
  private readonly started: number;
  private readonly startedAt: string;

  constructor(
    private readonly opts: { now: () => number; clock?: () => number; version: string },
  ) {
    this.started = this.tick();
    this.startedAt = new Date(opts.now()).toISOString();
  }

  private tick(): number {
    return (this.opts.clock ?? (() => globalThis.performance?.now?.() ?? Date.now()))();
  }

  /** Выполнить агентов в порядке графа. Уже выполненные ранее (в этой же трассе) считаются готовыми зависимостями. */
  async runGraph(agents: NexusAgent<B>[], board: B): Promise<void> {
    const done = new Set(this.runs.map((r) => r.id));
    for (const a of planOrder(agents, done)) await this.run(a, board);
  }

  async run(agent: NexusAgent<B>, board: B): Promise<AgentResult> {
    const t0 = this.tick();
    let res: AgentResult;
    try {
      res = await agent.run(board);
    } catch (e) {
      if (agent.critical) throw e;
      // Текст ошибки в трассу не пишем: в нём могут оказаться данные запроса.
      res = { input: '—', did: 'Агент завершился с ошибкой.', decision: 'skipped', reason: 'Внутренняя ошибка агента. Предложение разбора не затронуто.' };
    }
    const ms = Math.max(0, Math.round((this.tick() - t0) * 10) / 10);
    this.runs.push({
      id: agent.id,
      title: agent.title,
      after: agent.after,
      input: res.input,
      did: res.did,
      counts: res.counts ?? {},
      checks: res.checks ?? [],
      decision: res.decision,
      reason: res.reason,
      ...(res.methods ? { methods: res.methods } : {}),
      ...(res.mode ? { mode: res.mode } : {}),
      ms,
    });
    for (const f of res.flags ?? []) this.flags.push(f);
    return res;
  }

  /** Строки трассы на текущий момент — для проверки Quality Agent (нет ли персональных данных). */
  snapshotText(): string {
    return JSON.stringify({ runs: this.runs.map(({ input, did, checks, reason }) => ({ input, did, checks, reason })), flags: this.flags.map(({ title, reason, variants, explain }) => ({ title, reason, variants, explain })), decisions: this.decisions });
  }

  flagsSoFar(): readonly NexusStepFlag[] {
    return this.flags;
  }

  /** Уже записанные запуски агентов (оркестратор читает результаты, чтобы принять решение). */
  runsSoFar(): readonly NexusAgentRun[] {
    return this.runs;
  }

  /** Решение оркестратора: попадает в трассу. */
  decide(d: NexusOrchestratorDecision): void {
    this.decisions.push(d);
  }

  decisionsSoFar(): readonly NexusOrchestratorDecision[] {
    return this.decisions;
  }

  /** Итоговая трасса: сводка и очистка от персональных данных. */
  finish(totalAgents: number): NexusTrace {
    const needs = new Set(this.flags.map((f) => f.stepId));
    const trace: NexusTrace = {
      version: this.opts.version,
      startedAt: this.startedAt,
      totalMs: Math.max(0, Math.round((this.tick() - this.started) * 10) / 10),
      agents: this.runs,
      flags: this.flags,
      orchestrator: { decisions: this.decisions },
      summary: {
        agents: totalAgents,
        ran: this.runs.filter((r) => r.decision !== 'skipped').length,
        skipped: this.runs.filter((r) => r.decision === 'skipped').length,
        needsDoctor: needs.size,
        disagreements: this.runs.find((r) => r.id === 'review')?.counts.disagreements ?? 0,
        blocked: this.flags.filter((f) => f.decision === 'blocked').length,
      },
    };
    return redactDeep(trace).value;
  }
}

/** Худшее из решений: blocked > flagged_for_doctor > passed; skipped — только если других нет. */
export function worst(list: NexusDecision[]): NexusDecision {
  if (list.includes('blocked')) return 'blocked';
  if (list.includes('flagged_for_doctor')) return 'flagged_for_doctor';
  if (list.includes('passed')) return 'passed';
  return 'skipped';
}
