import { describe, expect, it } from 'vitest';
import { factsForCoaching, templateNote } from '../../src/lib/agents/coaching';
import { coachingForAccount } from '../../src/lib/coaching';
import { estimateCost, PRICES } from '../../src/lib/costs';
import type { LLMCompletion, LLMProvider } from '../../src/lib/llm/core';
import { recordingProvider, replayProvider, requestKey, type Recording } from '../../src/lib/llm/replay';
import { orchestrate } from '../../src/lib/orchestrator';
import { percentile, summarize, toRecord, type TraceRecord } from '../../src/lib/traces';
import { RECORDINGS, DEMO_MODE } from '../../src/lib/agentClient';
import { seeded } from './fixtures';

function rec(over: Partial<TraceRecord>): TraceRecord {
  return { id: 'x', at: 0, agent: 'coach', accountId: 'a', provider: 'gemini', model: 'gemini-3.5-flash-lite', cached: false, fellBack: false, inputTokens: 1000, outputTokens: 500, totalMs: 100, injectionsCaught: 0, piiMasked: 0, origin: 'browser', ...over };
}

describe('percentile', () => {
  it('uses nearest rank and returns null for no data', () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([5, 1, 3], 50)).toBe(3);
  });
});

describe('estimateCost', () => {
  it('prices a Gemini run from the listed per-million rates', () => {
    expect(estimateCost('gemini-3.5-flash-lite', 1000, 500)).toBeCloseTo((1000 * 0.3 + 500 * 2.5) / 1e6, 10);
  });
  it('returns null, never a guess, for an unpriced model or no model', () => {
    expect(estimateCost('llama-3.1-8b-instant', 1000, 500)).toBeNull();
    expect(estimateCost(null, 1, 1)).toBeNull();
    expect(Object.keys(PRICES)).not.toContain('llama-3.1-8b-instant');
  });
});

describe('summarize', () => {
  it('computes latency, fallback and cache rates per group', () => {
    const s = summarize([rec({ totalMs: 100 }), rec({ totalMs: 300, fellBack: true, provider: 'template', model: null, inputTokens: 0, outputTokens: 0 }), rec({ totalMs: 200, cached: true, inputTokens: 0, outputTokens: 0 })]);
    expect(s.total.runs).toBe(3);
    expect(s.total.p50).toBe(200);
    expect(s.total.fallbackRate).toBeCloseTo(1 / 3, 6);
    expect(s.total.cacheRate).toBeCloseTo(1 / 3, 6);
    expect(s.modelRuns).toBe(1);
  });
  it('costs template and cached runs at zero, prices Gemini, and flags unpriced Groq as n/a', () => {
    const tpl = summarize([rec({ provider: 'template', model: null, inputTokens: 0, outputTokens: 0 })]);
    expect(tpl.total.paidCost).toBe(0);
    expect(tpl.total.unpricedRuns).toBe(0);
    const gem = summarize([rec({})]);
    expect(gem.total.paidCost).toBeCloseTo(0.00155, 8);
    const groq = summarize([rec({ provider: 'groq', model: 'llama-3.1-8b-instant' })]);
    expect(groq.total.paidCost).toBeNull();
    expect(groq.total.unpricedRuns).toBe(1);
  });
  it('splits by agent, model and account and counts injections', () => {
    const s = summarize([rec({ agent: 'triage', accountId: 'x', injectionsCaught: 2 }), rec({ agent: 'coach', accountId: 'y', piiMasked: 3 })]);
    expect(s.byAgent.map((g) => g.key).sort()).toEqual(['coach', 'triage']);
    expect(s.byAccount.map((g) => g.key).sort()).toEqual(['x', 'y']);
    expect(s.injectionsCaught).toBe(2);
    expect(s.piiMasked).toBe(3);
  });
});

describe('record and replay', () => {
  const ds = seeded();
  const c = coachingForAccount(ds, 'lakeside')[0]!;
  const f = factsForCoaching(c, 'Lakeside Stays');
  const note = JSON.stringify({ message: templateNote(f), citedSteps: f.steps });
  const live: LLMProvider = {
    name: 'gemini',
    enabled: true,
    async complete(): Promise<LLMCompletion> {
      return { text: note, provider: 'gemini', model: 'gemini-3.5-flash-lite', inputTokens: 321, outputTokens: 87 };
    },
  };
  const task = { type: 'coach' as const, accountId: 'lakeside', cleanerId: c.cleanerId };

  async function recordOnce(): Promise<Recording[]> {
    const sink: Recording[] = [];
    await orchestrate(ds, task, { providers: [recordingProvider(live, (r) => sink.push(r))] });
    return sink;
  }

  it('records the raw reply with tokens, keyed by a hash of the request', async () => {
    const [r] = await recordOnce();
    expect(r).toMatchObject({ provider: 'gemini', model: 'gemini-3.5-flash-lite', text: note, inputTokens: 321, outputTokens: 87 });
    expect(r!.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('replay gives the identical draft and tokens as the live run, with no network', async () => {
    const recs = await recordOnce();
    const liveRun = await orchestrate(ds, task, { providers: [live] });
    const a = await orchestrate(ds, task, { providers: [replayProvider(recs)] });
    const b = await orchestrate(ds, task, { providers: [replayProvider(recs)] });
    expect(a.draft.text).toBe(liveRun.draft.text);
    expect(a.draft.source).toBe('gemini');
    expect(a.trace.inputTokens).toBe(321);
    // Deterministic: two replays agree on everything except timings.
    const strip = (d: typeof a.draft) => ({ ...d, attempts: d.attempts.map(({ ms: _ms, ...rest }) => rest) });
    expect(strip(b.draft)).toEqual(strip(a.draft));
    expect(b.trace.steps.map((s) => s.name)).toEqual(a.trace.steps.map((s) => s.name));
    expect({ ...b.trace, steps: 0, totalMs: 0 }).toEqual({ ...a.trace, steps: 0, totalMs: 0 });
  });

  it('replay still runs the guardrails: a recorded bad reply falls back to the template', async () => {
    const bad = JSON.stringify({ message: `Hi ${c.firstName}, you will be fired.`, citedSteps: [] });
    const sink: Recording[] = [];
    const badLive: LLMProvider = { ...live, complete: async () => ({ text: bad, provider: 'gemini', model: 'm' }) };
    await orchestrate(ds, task, { providers: [recordingProvider(badLive, (r) => sink.push(r))] });
    const out = await orchestrate(ds, task, { providers: [replayProvider(sink)] });
    expect(out.draft.source).toBe('template');
    expect(out.draft.text).not.toMatch(/fired/);
  });

  it('a request with no recording falls back to the template instead of failing', async () => {
    const other = { ...task, cleanerId: coachingForAccount(ds, 'lakeside')[1]!.cleanerId };
    const recs = await recordOnce();
    const out = await orchestrate(ds, other, { providers: [replayProvider(recs)] });
    expect(out.draft.source).toBe('template');
  });

  it('an empty recording set is disabled, so the app is not in demo mode', () => {
    expect(replayProvider([]).enabled).toBe(false);
    expect(DEMO_MODE).toBe(RECORDINGS.length > 0);
  });

  it('request keys differ when any part of the request differs', async () => {
    const base = { role: 'fast' as const, system: 's', user: 'u' };
    const k = await requestKey(base);
    expect(await requestKey({ ...base, user: 'v' })).not.toBe(k);
    expect(await requestKey({ ...base, role: 'draft' })).not.toBe(k);
  });

  it('toRecord keeps only counts and timings, no text', () => {
    const r = toRecord({ agent: 'coach', accountId: 'a', steps: [{ kind: 'tool', name: 'n', ok: true, ms: 1 }], provider: 'gemini', model: 'm', cached: false, inputTokens: 1, outputTokens: 2, totalMs: 3, injectionsCaught: 0, piiMasked: 0, fellBack: false }, 'browser', 'id', 5);
    expect(Object.keys(r)).not.toContain('steps');
  });
});

describe('the committed recordings', () => {
  it('every recorded coaching note replays as a model note, and nothing recorded contains personal data or keys', async () => {
    expect(RECORDINGS.length).toBeGreaterThan(0);
    const ds = seeded();
    let replayed = 0;
    for (const a of ds.accounts) {
      const n = a.id === 'lakeside' ? 6 : 1;
      for (const c of coachingForAccount(ds, a.id).filter((x) => x.needsCoaching).slice(0, n)) {
        const out = await orchestrate(ds, { type: 'coach', accountId: a.id, cleanerId: c.cleanerId }, { providers: [replayProvider(RECORDINGS)] });
        if (out.draft.source !== 'template') replayed++;
      }
    }
    expect(replayed).toBeGreaterThanOrEqual(8);
    const texts = JSON.stringify(RECORDINGS.map((r) => r.text));
    expect(texts).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(texts).not.toMatch(/https?:\/\//);
    expect(texts).not.toMatch(/(gsk_|AIza|sk-)[A-Za-z0-9_-]{10,}/);
  });
});
