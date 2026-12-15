/** Trace records and their summaries. Pure functions, used by the Ops view and the Worker's /traces endpoint. */
import { estimateCost } from './costs';
import type { Trace } from './harness';

export interface TraceRecord {
  id: string;
  at: number;
  agent: string;
  accountId: string;
  provider: string;
  model: string | null;
  cached: boolean;
  fellBack: boolean;
  inputTokens: number;
  outputTokens: number;
  totalMs: number;
  injectionsCaught: number;
  piiMasked: number;
  origin: 'browser' | 'worker';
}

export function toRecord(t: Trace, origin: TraceRecord['origin'], id: string, at: number): TraceRecord {
  return {
    id,
    at,
    agent: t.agent,
    accountId: t.accountId,
    provider: t.provider,
    model: t.model,
    cached: t.cached,
    fellBack: t.fellBack,
    inputTokens: t.inputTokens,
    outputTokens: t.outputTokens,
    totalMs: t.totalMs,
    injectionsCaught: t.injectionsCaught,
    piiMasked: t.piiMasked,
    origin,
  };
}

/** Nearest-rank percentile. Empty input gives null, never 0. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * s.length);
  return s[Math.min(s.length - 1, Math.max(0, rank - 1))] ?? null;
}

export interface Group {
  key: string;
  runs: number;
  p50: number | null;
  p95: number | null;
  fallbackRate: number;
  cacheRate: number;
  inputTokens: number;
  outputTokens: number;
  /** Paid-list-price estimate over the runs that have a verified price; null when none do. */
  paidCost: number | null;
  unpricedRuns: number;
}

function summarizeGroup(key: string, rows: TraceRecord[]): Group {
  let cost: number | null = null;
  let unpriced = 0;
  for (const r of rows) {
    // A cache hit or a template run used no tokens, so it costs nothing at any price.
    const c = r.inputTokens + r.outputTokens === 0 ? 0 : estimateCost(r.model, r.inputTokens, r.outputTokens);
    if (c === null) unpriced++;
    else cost = (cost ?? 0) + c;
  }
  const n = rows.length;
  return {
    key,
    runs: n,
    p50: percentile(rows.map((r) => r.totalMs), 50),
    p95: percentile(rows.map((r) => r.totalMs), 95),
    fallbackRate: n ? rows.filter((r) => r.fellBack).length / n : 0,
    cacheRate: n ? rows.filter((r) => r.cached).length / n : 0,
    inputTokens: rows.reduce((s, r) => s + r.inputTokens, 0),
    outputTokens: rows.reduce((s, r) => s + r.outputTokens, 0),
    paidCost: cost,
    unpricedRuns: unpriced,
  };
}

export interface Summary {
  total: Group;
  byAgent: Group[];
  byAccount: Group[];
  byModel: Group[];
  injectionsCaught: number;
  piiMasked: number;
  /** Runs where a model actually wrote the output (not a template, not a cache hit). */
  modelRuns: number;
}

function groupBy(rows: TraceRecord[], key: (r: TraceRecord) => string): Group[] {
  const m = new Map<string, TraceRecord[]>();
  for (const r of rows) {
    const k = key(r);
    const b = m.get(k);
    if (b) b.push(r);
    else m.set(k, [r]);
  }
  return [...m.entries()].map(([k, v]) => summarizeGroup(k, v)).sort((a, b) => b.runs - a.runs || a.key.localeCompare(b.key));
}

export function summarize(rows: TraceRecord[]): Summary {
  return {
    total: summarizeGroup('all', rows),
    byAgent: groupBy(rows, (r) => r.agent),
    byAccount: groupBy(rows, (r) => r.accountId),
    byModel: groupBy(rows, (r) => (r.provider === 'template' ? 'template (no model)' : `${r.provider} · ${r.model ?? 'unknown'}`)),
    injectionsCaught: rows.reduce((s, r) => s + r.injectionsCaught, 0),
    piiMasked: rows.reduce((s, r) => s + r.piiMasked, 0),
    modelRuns: rows.filter((r) => r.provider !== 'template' && !r.cached).length,
  };
}
