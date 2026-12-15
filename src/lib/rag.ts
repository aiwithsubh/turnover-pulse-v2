/**
 * Retrieval for the Support Copilot. Plain code, no model.
 * - Corpus = runbook paragraphs + per-account "fact" chunks generated from the account's own data.
 * - BM25 keyword scoring, with optional fusion of embedding similarity (reciprocal rank fusion) when vectors are supplied.
 * - A query-term coverage check decides whether the evidence is good enough to answer, or whether to say "I don't know".
 */
import { KB, sourceOf } from '../data/kb';
import { homeFailures } from './analytics';
import { coachingForAccount } from './coaching';
import { healthScore } from './score';
import type { Dataset } from './types';

export interface Chunk {
  /** `runbook-id#n` for the runbook, `acct:<account>:<topic>` for account data. */
  id: string;
  title: string;
  text: string;
  kind: 'runbook' | 'account';
  source: string;
  /** For runbook chunks: RapidEye's public guide (summarised) or the author's playbook. */
  origin?: 'rapideye' | 'author';
}

const STOP = new Set(
  'a an and are as at be by can do does did for from has have how i in is it its my of on or our so that the their them then there this to was we were what when where which who why will with you your should would could about into than also not no if any all'.split(' '),
);

/** Lowercase, split on non-letters/digits, drop stop words, and strip simple suffixes so "uploads" matches "upload". */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!raw || STOP.has(raw)) continue;
    let t = raw;
    if (t.length > 4 && (t.endsWith('ies') || t.endsWith('ied'))) t = t.slice(0, -3) + 'y';
    else if (t.length > 4 && t.endsWith('ing')) t = t.slice(0, -3);
    else if (t.length > 3 && t.endsWith('ed')) t = t.slice(0, -2);
    else if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
    if (t.length > 1) out.push(t);
  }
  return out;
}

export function runbookChunks(): Chunk[] {
  return KB.flatMap((d) => d.paras.map((p, i) => ({ id: `${d.id}#${i + 1}`, title: d.title, text: p, kind: 'runbook' as const, source: sourceOf(d), origin: d.origin })));
}

function n(x: number): string {
  return String(Math.round(x));
}

/** Facts about one account, as chunks the Copilot can cite. Numbers come straight from the data. */
export function accountChunks(ds: Dataset, accountId: string): Chunk[] {
  const a = ds.accounts.find((x) => x.id === accountId);
  if (!a) return [];
  const src = `Account data: ${a.name} (synthetic)`;
  const recent = ds.inspections.filter((i) => i.accountId === accountId && i.dayAgo < 7);
  const failed = recent.filter((i) => i.status === 'failed');
  const byReason = new Map<string, number>();
  for (const i of failed) byReason.set(i.failureReason ?? 'unknown', (byReason.get(i.failureReason ?? 'unknown') ?? 0) + 1);
  const reasons = [...byReason.entries()].sort((x, y) => y[1] - x[1]).map(([r, c]) => `${c} as "${r}"`).join(', ');
  const homes = homeFailures(ds, accountId, 7).filter((h) => h.failed > 0).slice(0, 3);
  const coaching = coachingForAccount(ds, accountId);
  const h = healthScore(ds, accountId);
  return [
    {
      id: `acct:${accountId}:failures`,
      title: `${a.name}: inspection failures, last 7 days`,
      text: `${a.name} had ${n(recent.length)} inspections in the last 7 days and ${n(failed.length)} failed${failed.length ? `: ${reasons}` : ''}.${homes.length ? ` Homes with the most failures: ${homes.map((x) => `${x.name} (${n(x.failed)})`).join(', ')}.` : ''}`,
      kind: 'account',
      source: src,
    },
    {
      id: `acct:${accountId}:health`,
      title: `${a.name}: health score`,
      text: `${a.name} health score is ${h.score.toFixed(0)} out of 100 (${h.status.replace('_', ' ')}). Findings actioned rate is ${n(h.current.far * 100)} percent over the last 14 days. Inspection coverage is ${n(h.current.coverage * 100)} percent and recording success is ${n(h.current.recording * 100)} percent.`,
      kind: 'account',
      source: src,
    },
    {
      id: `acct:${accountId}:coaching`,
      title: `${a.name}: cleaner coaching`,
      text: `${a.name} has ${n(coaching.filter((c) => c.needsCoaching).length)} cleaners who need coaching in the last 30 days. Too-short recordings total ${n(coaching.reduce((s, c) => s + c.tooShort, 0))} and pipeline failures total ${n(coaching.reduce((s, c) => s + c.productFailures, 0))}.`,
      kind: 'account',
      source: src,
    },
  ];
}

export interface Hit {
  chunk: Chunk;
  score: number;
  /** Share of the query's distinct terms that appear in this chunk (0..1). */
  coverage: number;
}

interface Index {
  chunks: Chunk[];
  tf: Map<string, number>[];
  len: number[];
  df: Map<string, number>;
  avg: number;
}

function buildIndex(chunks: Chunk[]): Index {
  const tf = chunks.map((c) => {
    const m = new Map<string, number>();
    for (const t of tokenize(`${c.title} ${c.title} ${c.text}`)) m.set(t, (m.get(t) ?? 0) + 1);
    return m;
  });
  const len = tf.map((m) => [...m.values()].reduce((s, v) => s + v, 0));
  const df = new Map<string, number>();
  for (const m of tf) for (const t of m.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  return { chunks, tf, len, df, avg: len.reduce((s, v) => s + v, 0) / Math.max(1, len.length) };
}

const K1 = 1.5;
const B = 0.75;

export function bm25(chunks: Chunk[], query: string, k = 4): Hit[] {
  const idx = buildIndex(chunks);
  const q = [...new Set(tokenize(query))];
  if (q.length === 0) return [];
  const N = chunks.length;
  const hits: Hit[] = [];
  chunks.forEach((chunk, i) => {
    const tf = idx.tf[i]!;
    let score = 0;
    let covered = 0;
    for (const t of q) {
      const f = tf.get(t) ?? 0;
      if (f === 0) continue;
      covered++;
      const df = idx.df.get(t) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * idx.len[i]!) / idx.avg)));
    }
    if (score > 0) hits.push({ chunk, score, coverage: covered / q.length });
  });
  return hits.sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id)).slice(0, k);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * (b[i] ?? 0);
    na += a[i]! * a[i]!;
    nb += (b[i] ?? 0) * (b[i] ?? 0);
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/**
 * Reciprocal rank fusion of BM25 and embedding similarity. `vectors` maps chunk id to its embedding and `queryVec` is the
 * question's. The fused list keeps each chunk's BM25 score and coverage, so the same sufficiency check still applies.
 */
export function fuse(chunks: Chunk[], query: string, vectors: Map<string, number[]>, queryVec: number[], k = 4): Hit[] {
  const lexical = bm25(chunks, query, chunks.length);
  const semantic = chunks
    .map((c) => ({ c, s: vectors.get(c.id) ? cosine(queryVec, vectors.get(c.id)!) : 0 }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);
  const score = new Map<string, number>();
  lexical.forEach((h, r) => score.set(h.chunk.id, (score.get(h.chunk.id) ?? 0) + 1 / (60 + r + 1)));
  semantic.forEach((x, r) => score.set(x.c.id, (score.get(x.c.id) ?? 0) + 1 / (60 + r + 1)));
  const lex = new Map(lexical.map((h) => [h.chunk.id, h]));
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, k)
    .map(([id]) => lex.get(id) ?? { chunk: chunks.find((c) => c.id === id)!, score: 0, coverage: 0 });
}

/**
 * Enough evidence to answer: either a strong keyword match on its own, or a decent match that also covers at least half of the
 * question's terms. The strong-match path exists because a long question can contain many words the runbook never uses
 * ("how many", "percentage") without being out of scope. These numbers were set after a first version (score 2.5 AND coverage 0.5)
 * wrongly refused 6 of 21 in-scope questions; the strong path then also needed some query coverage once a bigger corpus let a one-word match through ("write" in "Write me a poem"). See EVALS.md.
 */
export const SUFFICIENT = { strongScore: 5, strongCoverage: 0.3, minScore: 2.5, minCoverage: 0.5 } as const;

export function isSufficient(hits: Hit[]): boolean {
  const top = hits[0];
  if (!top) return false;
  return (top.score >= SUFFICIENT.strongScore && top.coverage >= SUFFICIENT.strongCoverage) || (top.score >= SUFFICIENT.minScore && top.coverage >= SUFFICIENT.minCoverage);
}

/** Deterministic query expansion for a second retrieval round when no model is available. */
const SYNONYMS: Record<string, string[]> = {
  fail: ['failed', 'failure', 'stuck'],
  upload: ['uploading', 'signal', 'connection'],
  slack: ['channel', 'alert'],
  missing: ['missed', 'skipped'],
  cleaner: ['coaching', 'behaviour'],
  claim: ['damage', 'evidence', 'deadline'],
  email: ['recipient', 'report'],
  stuck: ['stalled', 'rollout'],
  slow: ['latency'],
};

export function expandQuery(q: string): string {
  const extra = new Set<string>();
  for (const t of tokenize(q)) for (const s of SYNONYMS[t] ?? []) extra.add(s);
  return extra.size ? `${q} ${[...extra].join(' ')}` : q;
}
