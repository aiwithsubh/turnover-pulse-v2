import { describe, expect, it, vi } from 'vitest';
import { runChain, type ChainDeps, type DraftInput } from '../src/llm';

const input: DraftInput = {
  alertType: 'claim_clock',
  tone: 'friendly',
  language: 'en',
  facts: { account: 'Summit Vacation Co', home: 'Ridgeline Chalet 7', daysLeft: 5, estimatedCost: 1850, deadline: 'Dec 13', claimWindowDays: 14, dayNumber: 9 },
  keyFactKeys: ['daysLeft', 'estimatedCost', 'home'],
};

const GOOD = 'Hi Marcus, Summit Vacation Co still has an open claim at Ridgeline Chalet 7. We are on day 9 of 14, so 5 days are left to file (by Dec 13). Estimated cost: $1,850.';
const INVENTED = GOOD + ' Claims like this pay out 85% of the time.';

const groqOk = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const geminiOk = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });

/** Route mocked HTTP by host. */
function mockFetch(handlers: { groq?: () => Promise<Response> | Response; gemini?: () => Promise<Response> | Response }) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('groq.com')) {
      calls.push('groq');
      return handlers.groq ? handlers.groq() : new Response('', { status: 500 });
    }
    if (u.includes('googleapis.com')) {
      calls.push('gemini');
      return handlers.gemini ? handlers.gemini() : new Response('', { status: 500 });
    }
    throw new Error(`unexpected url ${u}`);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const base = (over: Partial<ChainDeps>): ChainDeps => ({
  fetch: (() => {
    throw new Error('no fetch');
  }) as unknown as typeof fetch,
  groqKey: 'gk',
  geminiKey: 'mk',
  sleep: async () => {},
  ...over,
});

describe('LLM provider chain (mocked HTTP)', () => {
  it('succeeds on Groq', async () => {
    const m = mockFetch({ groq: () => groqOk(GOOD) });
    const r = await runChain(input, base({ fetch: m.fetch }));
    expect(r.provider).toBe('groq');
    expect(r.model).toBe('llama-3.1-8b-instant');
    expect(r.text).toBe(GOOD);
    expect(m.calls).toEqual(['groq']);
  });

  it('Groq returns 429 -> Gemini answers (no retry on quota errors)', async () => {
    const m = mockFetch({ groq: () => new Response('quota', { status: 429 }), gemini: () => geminiOk(GOOD) });
    const r = await runChain(input, base({ fetch: m.fetch }));
    expect(r.provider).toBe('gemini');
    expect(m.calls).toEqual(['groq', 'gemini']);
    expect(r.attempts[0]?.reason).toBe('rate_limited_429');
  });

  it('Groq and Gemini fail (5xx, retried once each) -> Workers AI answers', async () => {
    const m = mockFetch({ groq: () => new Response('', { status: 503 }), gemini: () => new Response('', { status: 500 }) });
    const ai = { run: vi.fn(async () => ({ response: GOOD })) };
    const r = await runChain(input, base({ fetch: m.fetch, ai }));
    expect(r.provider).toBe('workers-ai');
    expect(m.calls).toEqual(['groq', 'groq', 'gemini', 'gemini']);
    expect(ai.run).toHaveBeenCalledOnce();
  });

  it('all providers fail -> no text (caller uses the template)', async () => {
    const m = mockFetch({ groq: () => new Response('', { status: 429 }), gemini: () => new Response('', { status: 429 }) });
    const ai = { run: vi.fn(async () => Promise.reject(new Error('daily free allocation exceeded'))) };
    const r = await runChain(input, base({ fetch: m.fetch, ai }));
    expect(r.text).toBeUndefined();
    expect(r.attempts.map((a) => a.provider)).toEqual(['groq', 'gemini', 'workers-ai']);
  });

  it('a timeout falls through to the next provider', async () => {
    const m = mockFetch({
      groq: () => new Promise<Response>(() => {}), // never resolves
      gemini: () => geminiOk(GOOD),
    });
    const r = await runChain(input, base({ fetch: m.fetch, providerTimeoutMs: 50, chainBudgetMs: 5000 }));
    expect(r.provider).toBe('gemini');
    expect(r.attempts.filter((a) => a.provider === 'groq').map((a) => a.reason)).toEqual(['timeout', 'timeout']);
  });

  it('a reply with an invented number is rejected and the next provider is used', async () => {
    const m = mockFetch({ groq: () => groqOk(INVENTED), gemini: () => geminiOk(GOOD) });
    const r = await runChain(input, base({ fetch: m.fetch }));
    expect(r.provider).toBe('gemini');
    expect(r.attempts[0]?.reason).toBe('invalid:invented_number:85');
  });

  it('skips providers that have no key / binding', async () => {
    const m = mockFetch({ gemini: () => geminiOk(GOOD) });
    const r = await runChain(input, base({ fetch: m.fetch, groqKey: undefined }));
    expect(m.calls).toEqual(['gemini']);
    expect(r.provider).toBe('gemini');
  });

  it('stops when the overall budget is used up', async () => {
    let t = 0;
    const m = mockFetch({ groq: () => new Response('', { status: 503 }), gemini: () => geminiOk(GOOD) });
    const r = await runChain(input, base({ fetch: m.fetch, now: () => (t += 4000) }));
    expect(r.text).toBeUndefined();
    expect(r.attempts.at(-1)?.reason).toBe('budget_exhausted');
  });

  it('ignores Gemini "thought" parts', async () => {
    const m = mockFetch({
      groq: () => new Response('', { status: 400 }),
      gemini: () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'thinking 123', thought: true }, { text: GOOD }] } }] })),
    });
    const r = await runChain(input, base({ fetch: m.fetch }));
    expect(r.text).toBe(GOOD);
  });
});
