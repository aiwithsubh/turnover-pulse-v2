/**
 * In-browser agent runs. The same orchestrator, guards and validators that run in the Worker run here, fed by a replay of
 * recorded model replies (DEMO_MODE) or by nothing (template path). With no recordings and no Worker, every run is a template run.
 */
import recorded from '../data/recorded-runs.json';
import type { TriageLines } from './api';
import type { GenerateDeps } from './llm/core';
import { replayProvider, type Recording } from './llm/replay';
import type { TriageResult } from './agents/triage';

export const RECORDINGS: Recording[] = recorded as Recording[];

/** True when recorded model runs are committed: the app then replays them instead of calling any Worker, so a demo is repeatable offline. */
export const DEMO_MODE = RECORDINGS.length > 0 && !replayOff();

/** `localStorage.tp-replay = 'off'` turns replay off, so tests (and a curious reader) can see the no-recording behaviour. */
function replayOff(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('tp-replay') === 'off';
  } catch {
    return false;
  }
}

export function localDeps(): GenerateDeps {
  return { providers: DEMO_MODE ? [replayProvider(RECORDINGS)] : [] };
}

export function toTriageLines(r: TriageResult): TriageLines | null {
  if (r.source === 'template' || r.llmLines === 0) return null;
  return {
    source: r.source,
    model: r.model ?? null,
    cached: r.cached,
    llmLines: r.llmLines,
    lines: r.groups.map((g) => ({ id: g.id, why: g.why, count: g.count, cost: Math.round(g.estimatedCost) })),
  };
}
