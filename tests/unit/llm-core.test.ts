import { describe, expect, it } from 'vitest';
import { extractJson, generateJSON, ProviderError, TokenLimiter, type CacheStore, type LLMCompletion, type LLMProvider, type Validator } from '../../src/lib/llm/core';
import type { ProviderName } from '../../src/lib/llm/models.config';

const req = { role: 'fast' as const, system: 's', user: 'u' };
const okValidator: Validator<{ n: number }> = (raw) => (raw && typeof raw === 'object' && typeof (raw as { n?: unknown }).n === 'number' ? { ok: true, value: raw as { n: number } } : { ok: false, reason: 'schema' });
const noSleep = async () => undefined;

function provider(name: ProviderName, behave: () => Promise<string> | string, enabled = true): LLMProvider & { calls: number } {
  const p = {
    name,
    enabled,
    calls: 0,
    async complete(): Promise<LLMCompletion> {
      p.calls += 1;
      const text = await behave();
      return { text, provider: name, model: `${name}-m`, inputTokens: 10, outputTokens: 5 };
    },
  };
  return p;
}

describe('extractJson', () => {
  it('handles fences, prose and plain JSON', () => {
    expect(extractJson('{"n":1}')).toEqual({ n: 1 });
    expect(extractJson('Sure!\n```json\n{"n":2}\n```')).toEqual({ n: 2 });
    expect(extractJson('here you go {"n":3} thanks')).toEqual({ n: 3 });
  });
  it('throws when there is no object', () => {
    expect(() => extractJson('no json here')).toThrow();
  });
});

describe('TokenLimiter', () => {
  it('spends the budget then refuses, and refills over time', () => {
    let t = 0;
    const l = new TokenLimiter({ groq: 2 }, () => t);
    expect(l.take('groq')).toBe(true);
    expect(l.take('groq')).toBe(true);
    expect(l.take('groq')).toBe(false);
    t += 30_000; // half a minute refills one token at 2 per minute
    expect(l.take('groq')).toBe(true);
    expect(l.take('groq')).toBe(false);
  });
});

describe('generateJSON', () => {
  it('returns the first provider that gives valid JSON and records token usage', async () => {
    const groq = provider('groq', () => '{"n":1}');
    const gem = provider('gemini', () => '{"n":2}');
    const r = await generateJSON(req, okValidator, 't', { providers: [gem, groq], sleep: noSleep });
    expect(r.ok && r.provider).toBe('groq'); // order is groq -> gemini regardless of array order
    expect(gem.calls).toBe(0);
    expect(r.attempts[0]).toMatchObject({ ok: true, inputTokens: 10, outputTokens: 5 });
  });

  it('moves on at once after a 429, never retrying that provider', async () => {
    const groq = provider('groq', () => { throw new ProviderError('rate_limited_429', false); });
    const gem = provider('gemini', () => '{"n":2}');
    const r = await generateJSON(req, okValidator, 't', { providers: [groq, gem], sleep: noSleep });
    expect(groq.calls).toBe(1);
    expect(r.ok && r.provider).toBe('gemini');
  });

  it('retries a 5xx once, then falls through', async () => {
    const groq = provider('groq', () => { throw new ProviderError('http_503', true); });
    const gem = provider('gemini', () => '{"n":2}');
    const r = await generateJSON(req, okValidator, 't', { providers: [groq, gem], sleep: noSleep });
    expect(groq.calls).toBe(2);
    expect(r.ok && r.provider).toBe('gemini');
  });

  it('treats invalid JSON and schema failures as a reason to try the next provider', async () => {
    const groq = provider('groq', () => 'not json at all');
    const gem = provider('gemini', () => '{"wrong":true}');
    const wk = provider('workers-ai', () => '{"n":3}');
    const r = await generateJSON(req, okValidator, 't', { providers: [groq, gem, wk], sleep: noSleep });
    expect(r.ok && r.provider).toBe('workers-ai');
    expect(r.attempts.map((a) => a.reason)).toEqual(['invalid:not_json', 'invalid:schema', undefined]);
  });

  it('skips providers with no key', async () => {
    const groq = provider('groq', () => '{"n":1}', false);
    const gem = provider('gemini', () => '{"n":2}');
    const r = await generateJSON(req, okValidator, 't', { providers: [groq, gem], sleep: noSleep });
    expect(groq.calls).toBe(0);
    expect(r.ok && r.provider).toBe('gemini');
  });

  it('skips a provider whose local rate budget is spent', async () => {
    const limiter = new TokenLimiter({ groq: 1, gemini: 5 });
    const groq = provider('groq', () => '{"n":1}');
    const gem = provider('gemini', () => '{"n":2}');
    await generateJSON(req, okValidator, 'a', { providers: [groq, gem], limiter, sleep: noSleep });
    const r = await generateJSON({ ...req, user: 'different' }, okValidator, 'a', { providers: [groq, gem], limiter, sleep: noSleep });
    expect(r.ok && r.provider).toBe('gemini');
    expect(r.attempts[0]?.reason).toBe('local_rate_limit');
  });

  it('fails cleanly when every provider fails', async () => {
    const groq = provider('groq', () => { throw new ProviderError('http_401', false); });
    const r = await generateJSON(req, okValidator, 't', { providers: [groq], sleep: noSleep });
    expect(r.ok).toBe(false);
    expect(r.attempts).toHaveLength(1);
  });

  it('caches by input hash and does not call the model twice', async () => {
    const store = new Map<string, string>();
    const cache: CacheStore = { get: async (k) => store.get(k) ?? null, put: async (k, v) => void store.set(k, v) };
    const groq = provider('groq', () => '{"n":7}');
    const a = await generateJSON(req, okValidator, 't', { providers: [groq], cache, sleep: noSleep });
    const b = await generateJSON(req, okValidator, 't', { providers: [groq], cache, sleep: noSleep });
    expect(groq.calls).toBe(1);
    expect(a.ok && a.cached).toBe(false);
    expect(b.ok && b.cached).toBe(true);
    // A different input is a different key.
    await generateJSON({ ...req, user: 'other' }, okValidator, 't', { providers: [groq], cache, sleep: noSleep });
    expect(groq.calls).toBe(2);
  });

  it('ignores a cache entry that no longer passes validation', async () => {
    const cache: CacheStore = { get: async () => JSON.stringify({ value: { bad: 1 }, provider: 'groq', model: 'm' }), put: async () => undefined };
    const groq = provider('groq', () => '{"n":9}');
    const r = await generateJSON(req, okValidator, 't', { providers: [groq], cache, sleep: noSleep });
    expect(groq.calls).toBe(1);
    expect(r.ok && r.cached).toBe(false);
  });
});
