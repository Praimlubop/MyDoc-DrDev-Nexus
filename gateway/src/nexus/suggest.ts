/**
 * Разбор протокола через Nexus Orchestrator.
 *
 * Фаза 1 — сам разбор (Protocol → Rules → Memory): те же функции, что работали в маршруте раньше, в том же порядке.
 * Затем маршрут сохраняет предложения (materialize). Фаза 2 — проверки (Semantic, Review, Safety, Continuity,
 * Scheduling, Quality): работают на копиях данных и предложение не меняют. Сбой фазы 2 не роняет разбор:
 * шаги сохраняются и уходят врачу, трассы просто не будет.
 */
import type { CareStep, NexusTrace } from '../../../contracts/api.ts';
import { ENGINE_VERSION } from '../care/engine.ts';
import {
  continuityAgent,
  memoryAgent,
  protocolAgent,
  qualityAgent,
  reviewAgent,
  rulesAgent,
  safetyAgent,
  schedulingAgent,
  semanticAgent,
  SUGGEST_AGENTS,
  type SuggestBoard,
  type SuggestIO,
} from './agents.ts';
import { arbitrate } from './arbiter.ts';
import { ORCHESTRATOR_VERSION, Orchestrator } from './orchestrator.ts';

export async function nexusSuggest(io: SuggestIO, opts: { now: () => number; clock?: () => number }): Promise<{ trace?: NexusTrace; fresh: CareStep[] }> {
  const orc = new Orchestrator<SuggestBoard>({ now: opts.now, clock: opts.clock, version: `${ORCHESTRATOR_VERSION} · ${ENGINE_VERSION}` });
  const board: SuggestBoard = {
    io,
    bookable: io.ctx.services.filter((x) => x.online !== false),
    open: [],
    proposals: [],
    lookups: [],
    fresh: [],
    semantic: [],
    snapshot: () => orc.snapshotText(),
    flagged: () => orc.flagsSoFar(),
  };

  // Фаза 1: разбор. Ошибки критичных агентов пробрасываются — как без оркестратора.
  await orc.runGraph([protocolAgent, rulesAgent, memoryAgent], board);
  const fresh = io.materialize(board.proposals);

  // Фаза 2: проверки на копиях — агенты физически не могут изменить сохранённые шаги.
  try {
    board.open = structuredClone(board.open);
    board.proposals = structuredClone(board.proposals);
    board.fresh = structuredClone(fresh);
    board.semantic = board.open.map(() => null);
    await orc.runGraph([semanticAgent, reviewAgent, safetyAgent, continuityAgent, schedulingAgent], board);
    // Оркестратор читает результаты агентов и принимает решения (запись в трассе); затем итоговая проверка качества.
    arbitrate(orc, board);
    await orc.runGraph([qualityAgent], board);
    return { trace: orc.finish(SUGGEST_AGENTS.length), fresh };
  } catch {
    return { fresh };
  }
}
