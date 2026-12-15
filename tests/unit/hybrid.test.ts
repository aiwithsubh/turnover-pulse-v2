import { describe, expect, it } from 'vitest';
import { IDK, runCopilot, type SemanticIndex } from '../../src/lib/agents/copilot';
import type { LLMCompletion, LLMProvider } from '../../src/lib/llm/core';
import { docText, embedBatch, EMBED_DIMS, normalize, packVectors, queryText, unpackVectors } from '../../src/lib/llm/embed';
import { cosine, type Chunk } from '../../src/lib/rag';

const chunks: Chunk[] = [
  { id: 'g:1', title: 'Delivery semantics', text: 'Deliveries are retried six times over about 14 hours and the receiver must answer within 10 seconds.', kind: 'runbook', source: 's', origin: 'rapideye' },
  { id: 'g:2', title: 'Baseline photos', text: 'A baseline import adds one to 25 photos at a time and never replaces existing ones.', kind: 'runbook', source: 's', origin: 'rapideye' },
  { id: 'g:3', title: 'Hats', text: 'Hats and coats are stored in the hall cupboard near the stairs and nothing else.', kind: 'runbook', source: 's', origin: 'rapideye' },
];

function provider(reply: (user: string) => string): LLMProvider & { calls: number } {
  const p = {
    name: 'gemini' as const,
    enabled: true,
    calls: 0,
    async complete(req: { user: string }): Promise<LLMCompletion> {
      p.calls++;
      return { text: reply(req.user), provider: 'gemini', model: 'stub', inputTokens: 10, outputTokens: 5 };
    },
  };
  return p;
}

describe('embedding helpers', () => {
  it('normalises, packs to int8 and restores within quantisation error', () => {
    const v = normalize([3, 4, 0]);
    expect(Math.hypot(...v)).toBeCloseTo(1, 6);
    const back = unpackVectors(packVectors([v]))[0]!;
    expect(cosine(v, back)).toBeGreaterThan(0.999);
  });
  it('uses the documented prefixes and the requested dimensionality', async () => {
    expect(queryText('how many photos')).toBe('task: question answering | query: how many photos');
    expect(docText({ title: 'T', text: 'body' })).toBe('title: T | text: body');
    let sent: { requests: { model: string; outputDimensionality: number; content: { parts: { text: string }[] } }[] } | undefined;
    let header = '';
    const fakeFetch = async (_u: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      header = String((init.headers as Record<string, string>)['x-goog-api-key']);
      return new Response(JSON.stringify({ embeddings: sent!.requests.map(() => ({ values: [1, 2, 2] })) }), { status: 200 });
    };
    const out = await embedBatch(fakeFetch, 'k', ['a', 'b']);
    expect(out).toHaveLength(2);
    expect(sent!.requests[0]!.model).toBe('models/gemini-embedding-2');
    expect(sent!.requests[0]!.outputDimensionality).toBe(EMBED_DIMS);
    expect(header).toBe('k');
  });
  it('throws on an HTTP error or a wrong count, so the caller falls back to keywords', async () => {
    await expect(embedBatch(async () => new Response('no', { status: 429 }), 'k', ['a'])).rejects.toThrow(/embed_http_429/);
    await expect(embedBatch(async () => new Response(JSON.stringify({ embeddings: [] }), { status: 200 }), 'k', ['a'])).rejects.toThrow('embed_shape');
  });
});

describe('hybrid retrieval in the Copilot', () => {
  // Fake semantic space: the question about "attempts" is close to chunk g:1 even though it shares no keyword with it.
  const vectors = new Map([['g:1', [1, 0]], ['g:2', [0, 1]], ['g:3', [-1, 0]]]);
  const semantic = (qv: number[] | null): SemanticIndex => ({ vectors, embedQuery: async () => qv });

  it('finds a passage by meaning when no keyword matches, and the model answers from it', async () => {
    const p = provider((u) => {
      const ids = (JSON.parse(u.slice(6)) as { passages: { id: string }[] }).passages.map((x) => x.id);
      expect(ids[0]).toBe('g:1');
      return JSON.stringify({ answer: 'Deliveries are retried six times over about 14 hours, and your receiver must answer within 10 seconds.', citations: ['g:1'] });
    });
    const r = await runCopilot('how persistent is the sender when my endpoint is down', chunks, { providers: [p] }, undefined, { semantic: semantic([1, 0.05]) });
    expect(r.retrieval).toBe('hybrid');
    expect(r.outcome).toBe('answered');
    expect(r.source).toBe('gemini');
    expect(r.citations[0]!.id).toBe('g:1');
  });

  it('an explicit refusal from the model becomes I-don\'t-know, never a quoted passage', async () => {
    const p = provider(() => JSON.stringify({ answer: '', citations: [] }));
    const r = await runCopilot('write me a poem about the sea', chunks, { providers: [p] }, undefined, { semantic: semantic([0.2, 0.2]) });
    expect(r.outcome).toBe('idk');
    expect(r.answer).toBe(IDK);
    expect(r.citations).toEqual([]);
  });

  it('when the model fails and the keywords do not support the question, it says I don\'t know instead of quoting', async () => {
    const p = provider(() => 'not json at all');
    const r = await runCopilot('what is the best pizza topping', chunks, { providers: [p] }, undefined, { semantic: semantic([0.1, 0.9]) });
    expect(r.outcome).toBe('idk');
    expect(r.source).toBe('none');
    expect(r.fallbackReasons?.length).toBeGreaterThan(0);
  });

  it('when the embedding service is down it quietly stays keyword-only', async () => {
    const p = provider(() => JSON.stringify({ answer: 'A baseline import adds one to 25 photos at a time and never replaces existing ones.', citations: ['g:2'] }));
    const r = await runCopilot('How many photos can a baseline import add?', chunks, { providers: [p] }, undefined, { semantic: semantic(null) });
    expect(r.retrieval).toBe('keyword');
    expect(r.outcome).toBe('answered');
  });

  it('records the reasons a model reply was not used when it falls back to quoting', async () => {
    const p = provider(() => JSON.stringify({ answer: 'You get 999 photos at a time which is far more than the documentation says.', citations: ['g:2'] }));
    const r = await runCopilot('How many photos can a baseline import add?', chunks, { providers: [p] }, undefined, { semantic: semantic([0, 1]) });
    expect(r.source).toBe('extractive');
    expect(r.fallbackReasons?.some((x) => x.includes('invented_number'))).toBe(true);
  });
});
