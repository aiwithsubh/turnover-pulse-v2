import { generateDataset } from '../../src/lib/generator';
import { TokenLimiter, type CacheStore } from '../../src/lib/llm/core';
import { RPM_BUDGET } from '../../src/lib/llm/models.config';
import { buildProviders } from '../../src/lib/llm/providers';
import { handleRpc } from '../../src/lib/mcp/tools';
import type { Trace } from '../../src/lib/harness';
import { chunkGuide, GUIDE_URL } from '../../src/lib/guide';
import { docText, embedBatch, normalize, packVectors, queryText, unpackVectors } from '../../src/lib/llm/embed';
import type { SemanticIndex } from '../../src/lib/agents/copilot';
import { runbookChunks, type Chunk } from '../../src/lib/rag';
import { orchestrate, OrchestratorError } from '../../src/lib/orchestrator';
import type { Dataset } from '../../src/lib/types';
import { verifyWebhook } from '../../src/lib/webhook';
import { LIMITS } from './config';
import { runChain, type AiLike, type AlertType, type DraftInput } from './llm';

export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  AI?: AiLike;
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  /** Real receiver secret (Worker secret, never committed). */
  WEBHOOK_SECRET?: string;
  /** Public demo secret used by the in-browser panel. Events it signs are stored with source = 'demo'. */
  DEMO_WEBHOOK_SECRET?: string;
  /** Comma-separated list of allowed browser origins. */
  ALLOWED_ORIGINS?: string;
  GROQ_MODEL?: string;
  GEMINI_MODEL?: string;
  WORKERS_AI_MODEL?: string;
  /** Test-only multiplier for the in-memory per-provider request budget. */
  LIMITER_SCALE?: string;
}

const ALERT_TYPES: AlertType[] = ['recording_failures', 'coverage_drop', 'claim_clock', 'stalled_onboarding', 'expansion'];

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const h: Record<string, string> = { vary: 'Origin' };
  if (origin && allowed.includes(origin)) {
    h['access-control-allow-origin'] = origin;
    h['access-control-allow-methods'] = 'GET, POST, OPTIONS';
    h['access-control-allow-headers'] = 'content-type, webhook-id, webhook-timestamp, webhook-signature, x-demo-report, mcp-protocol-version, accept';
    h['access-control-max-age'] = '86400';
  }
  return h;
}

function json(req: Request, env: Env, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders(req, env) },
  });
}

/** Reads the body with a hard size cap (checks the header, then the bytes actually read). */
async function readBody(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > LIMITS.maxBodyBytes) return null;
  const buf = await req.arrayBuffer();
  if (buf.byteLength > LIMITS.maxBodyBytes) return null;
  return new TextDecoder().decode(buf);
}

function clientIp(req: Request): string {
  return req.headers.get('cf-connecting-ip') ?? 'unknown';
}

/** Atomic counter in D1 (one upsert). Returns the new count. */
async function bump(env: Env, key: string, ttlSec: number): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    `INSERT INTO rate_counters (key, count, expires_at) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET count = count + 1
     RETURNING count`,
  )
    .bind(key, now + ttlSec)
    .first<{ count: number }>();
  return row?.count ?? 1;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Stable JSON: sorted keys, so the same facts always hash the same. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

export function parseDraftInput(raw: unknown): (DraftInput & { regenerate: boolean }) | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!ALERT_TYPES.includes(r.alertType as AlertType)) return null;
  if (r.tone !== 'friendly' && r.tone !== 'direct') return null;
  if (r.language !== 'en' && r.language !== 'es') return null;
  if (!r.facts || typeof r.facts !== 'object' || Array.isArray(r.facts)) return null;
  const facts: Record<string, string | number> = {};
  const entries = Object.entries(r.facts as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 40) return null;
  for (const [k, v] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)) return null;
    if (typeof v === 'number' && Number.isFinite(v)) facts[k] = v;
    else if (typeof v === 'string' && v.length <= 300) facts[k] = v;
    else return null;
  }
  if (typeof facts.account !== 'string') return null;
  const keys = Array.isArray(r.keyFactKeys) ? r.keyFactKeys.filter((k): k is string => typeof k === 'string' && k in facts).slice(0, 10) : [];
  return { alertType: r.alertType as AlertType, tone: r.tone, language: r.language, facts, keyFactKeys: keys, regenerate: r.regenerate === true };
}

async function logDraft(env: Env, provider: string, model: string | null, latencyMs: number, fallbackReason: string | null, cached: boolean): Promise<void> {
  try {
    await env.DB.prepare('INSERT INTO draft_log (provider, model, latency_ms, fallback_reason, cached, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(provider, model, latencyMs, fallbackReason, cached ? 1 : 0, new Date().toISOString())
      .run();
  } catch {
    // Logging must never break a draft.
  }
}

async function handleDraft(req: Request, env: Env): Promise<Response> {
  const started = Date.now();
  const body = await readBody(req);
  if (body === null) return json(req, env, { error: 'body_too_large' }, 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json(req, env, { error: 'invalid_json' }, 400);
  }
  const input = parseDraftInput(parsed);
  if (!input) return json(req, env, { error: 'invalid_input' }, 400);

  const cacheKey = `draft:${await sha256Hex(stable({ t: input.alertType, f: input.facts, tone: input.tone, l: input.language }))}`;
  if (!input.regenerate) {
    const hit = await env.CACHE.get<{ text: string; provider: string; model: string }>(cacheKey, 'json');
    if (hit) {
      await logDraft(env, hit.provider, hit.model, Date.now() - started, null, true);
      return json(req, env, { text: hit.text, source: hit.provider, model: hit.model, cached: true });
    }
  }

  // Quota protection: per-IP per minute and a global daily cap. Over a limit -> the browser uses its template.
  const minute = Math.floor(Date.now() / 60_000);
  const ipCount = await bump(env, `ip:${clientIp(req)}:${minute}`, 120);
  if (ipCount > LIMITS.perIpPerMinute) {
    await logDraft(env, 'template', null, Date.now() - started, 'ip_rate_limit', false);
    return json(req, env, { source: 'template', reason: 'rate_limited' });
  }
  const dayCount = await bump(env, `day:${today()}`, 2 * 86_400);
  if (dayCount > LIMITS.globalPerDay) {
    await logDraft(env, 'template', null, Date.now() - started, 'daily_cap', false);
    return json(req, env, { source: 'template', reason: 'daily_cap' });
  }

  const result = await runChain(input, {
    fetch: (u, i) => fetch(u, i),
    ai: env.AI,
    groqKey: env.GROQ_API_KEY,
    geminiKey: env.GEMINI_API_KEY,
    models: { groq: env.GROQ_MODEL, gemini: env.GEMINI_MODEL, workersAi: env.WORKERS_AI_MODEL },
  });
  const failures = result.attempts.filter((a) => !a.ok).map((a) => `${a.provider}:${a.reason}`).join(',') || null;
  if (!result.text || !result.provider) {
    await logDraft(env, 'template', null, Date.now() - started, failures ?? 'no_providers', false);
    return json(req, env, { source: 'template', reason: 'all_providers_failed' });
  }
  await env.CACHE.put(cacheKey, JSON.stringify({ text: result.text, provider: result.provider, model: result.model }), {
    expirationTtl: LIMITS.cacheTtlSeconds,
  });
  await logDraft(env, result.provider, result.model ?? null, Date.now() - started, failures, false);
  return json(req, env, { text: result.text, source: result.provider, model: result.model, cached: false });
}

async function handleWebhook(req: Request, env: Env): Promise<Response> {
  const ipCount = await bump(env, `wh:${clientIp(req)}:${Math.floor(Date.now() / 60_000)}`, 120);
  if (ipCount > LIMITS.webhookPerIpPerMinute) return json(req, env, { error: 'rate_limited' }, 429);
  const body = await readBody(req);
  if (body === null) return json(req, env, { error: 'body_too_large' }, 413);

  // Real secret first; the public demo secret is accepted only so the browser panel can show a real round trip.
  let source: 'signed' | 'demo' | null = null;
  let lastError = 'signature_invalid';
  for (const [secret, label] of [
    [env.WEBHOOK_SECRET, 'signed'],
    [env.DEMO_WEBHOOK_SECRET, 'demo'],
  ] as const) {
    if (!secret) continue;
    const v = await verifyWebhook(req.headers, body, { secret });
    if (v.ok) {
      source = label;
      break;
    }
    lastError = v.error ?? lastError;
    if (v.error === 'malformed_headers' || v.error === 'timestamp_out_of_window') break; // same for any secret
  }
  if (!source) {
    // The browser demo asks for rejections in the body (HTTP 200), so the page logs no network error.
    // Real senders still get a 4xx, which is what tells them the request was refused.
    if (req.headers.get('x-demo-report') === '1') return json(req, env, { result: 'rejected', error: lastError });
    return json(req, env, { error: lastError }, lastError === 'malformed_headers' ? 400 : 401);
  }

  let type = 'unknown';
  let inspectionId = '';
  try {
    const env_ = JSON.parse(body) as { type?: unknown; data?: { id?: unknown } };
    if (typeof env_.type === 'string') type = env_.type.slice(0, 64);
    if (typeof env_.data?.id === 'string') inspectionId = env_.data.id.slice(0, 128);
  } catch {
    return json(req, env, { error: 'invalid_json' }, 400);
  }
  const id = req.headers.get('webhook-id') ?? '';
  // Dedupe with a unique key: the insert is atomic, so two concurrent deliveries cannot both be accepted.
  const res = await env.DB.prepare(
    'INSERT OR IGNORE INTO webhook_events (webhook_id, type, inspection_id, source, payload, received_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
  )
    .bind(id, type, inspectionId, source, body, new Date().toISOString())
    .run();
  // Duplicate: acknowledge with 200 so an at-least-once sender stops retrying, but do not process it again.
  if ((res.meta.changes ?? 0) === 0) return json(req, env, { result: 'duplicate' });
  return json(req, env, { result: 'accepted', source });
}

/** Seeded synthetic dataset for the mock MCP server. Built once per isolate (about 5 ms) and reused. */
let mockDataset: Dataset | null = null;
function dataset(): Dataset {
  if (!mockDataset) mockDataset = generateDataset();
  return mockDataset;
}

const MCP_PER_MINUTE = 120;

/** Mock RapidEye MCP server (Streamable HTTP, JSON responses only). Read-only; create_task is a dry run. */
async function handleMcp(req: Request, env: Env): Promise<Response> {
  const count = await bump(env, `mcp:${clientIp(req)}:${Math.floor(Date.now() / 60_000)}`, 120);
  if (count > MCP_PER_MINUTE) return json(req, env, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'rate limited, retry in a minute' } }, 429);
  const body = await readBody(req);
  if (body === null) return json(req, env, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'body too large' } }, 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json(req, env, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }
  const out = handleRpc(dataset(), parsed);
  if (out === null) return new Response(null, { status: 202, headers: corsHeaders(req, env) });
  return json(req, env, out);
}


const TRIAGE_PER_MINUTE = 6;

/** Best-effort: a missing table (older database) or any D1 error must never break an agent response. */
async function saveTrace(env: Env, t: Trace): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO agent_traces (id, created_at, agent, account_id, provider, model, cached, fell_back, input_tokens, output_tokens, total_ms, injections, pii_masked)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
    )
      .bind(crypto.randomUUID(), new Date().toISOString(), t.agent, t.accountId, t.provider, t.model, t.cached ? 1 : 0, t.fellBack ? 1 : 0, t.inputTokens, t.outputTokens, Math.round(t.totalMs), t.injectionsCaught, t.piiMasked)
      .run();
  } catch {
    /* tracing is optional */
  }
}
/** In-memory token buckets per provider, one set per isolate. The D1 counters below are the cross-isolate guard. */
let limiterInstance: TokenLimiter | undefined;
/** Built on first use so a test can raise the budget with LIMITER_SCALE. Production leaves it unset (scale 1). */
function getLimiter(env: Env): TokenLimiter {
  if (!limiterInstance) {
    const scale = Number(env.LIMITER_SCALE ?? '1') || 1;
    limiterInstance = new TokenLimiter(Object.fromEntries(Object.entries(RPM_BUDGET).map(([k, v]) => [k, v * scale])));
  }
  return limiterInstance;
}

/**
 * Triage Agent. The Worker derives the account's open finding groups itself (ranking is plain code), so the browser
 * can never choose which findings or tenant the model sees. The model only rewrites each group's one-liner.
 */
async function handleTriage(req: Request, env: Env): Promise<Response> {
  const started = Date.now();
  const body = await readBody(req);
  if (body === null) return json(req, env, { error: 'body_too_large' }, 413);
  let accountId: string | undefined;
  try {
    const parsed = JSON.parse(body || '{}') as { accountId?: unknown };
    if (parsed.accountId !== undefined) {
      if (typeof parsed.accountId !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(parsed.accountId)) return json(req, env, { error: 'invalid_input' }, 400);
      accountId = parsed.accountId;
    }
  } catch {
    return json(req, env, { error: 'invalid_json' }, 400);
  }
  const ds = dataset();
  if (accountId !== undefined && !ds.accounts.some((a) => a.id === accountId)) return json(req, env, { error: 'unknown_account' }, 404);

  const minute = Math.floor(Date.now() / 60_000);
  if ((await bump(env, `tri:${clientIp(req)}:${minute}`, 120)) > TRIAGE_PER_MINUTE) return json(req, env, { source: 'template', reason: 'rate_limited' });
  if ((await bump(env, `day:${today()}`, 2 * 86_400)) > LIMITS.globalPerDay) return json(req, env, { source: 'template', reason: 'daily_cap' });

  const out = await orchestrate(ds, { type: 'triage', accountId }, agentDeps(env));
  const result = out.result;
  await saveTrace(env, out.trace);
  return json(req, env, {
    source: result.source,
    model: result.model ?? null,
    cached: result.cached,
    llmLines: result.llmLines,
    lines: result.groups.map((g) => ({ id: g.id, why: g.why, count: g.count, cost: Math.round(g.estimatedCost) })),
    latencyMs: Date.now() - started,
    attempts: result.attempts.map((a) => ({ provider: a.provider, ok: a.ok, reason: a.reason ?? null, ms: a.ms })),
    trace: out.trace,
  });
}

function agentDeps(env: Env) {
  const cache: CacheStore = {
    get: (k) => env.CACHE.get(`ag:${k}`),
    put: (k, v, ttl) => env.CACHE.put(`ag:${k}`, v, { expirationTtl: ttl }),
  };
  return {
    providers: buildProviders({ fetch: (u, i) => fetch(u, i), groqKey: env.GROQ_API_KEY, geminiKey: env.GEMINI_API_KEY, ai: env.AI }),
    limiter: getLimiter(env),
    cache,
    budgetMs: 15_000,
  };
}

/** Coaching Agent. The account and cleaner are checked by the orchestrator; the browser only names them. */
async function handleCoach(req: Request, env: Env): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return json(req, env, { error: 'body_too_large' }, 413);
  let ids: { accountId: string; cleanerId: string };
  try {
    const p = JSON.parse(body || '{}') as { accountId?: unknown; cleanerId?: unknown };
    if (typeof p.accountId !== 'string' || typeof p.cleanerId !== 'string' || !/^[A-Za-z0-9_-]{1,60}$/.test(p.accountId) || !/^[A-Za-z0-9_-]{1,60}$/.test(p.cleanerId)) return json(req, env, { error: 'invalid_input' }, 400);
    ids = { accountId: p.accountId, cleanerId: p.cleanerId };
  } catch {
    return json(req, env, { error: 'invalid_json' }, 400);
  }
  const minute = Math.floor(Date.now() / 60_000);
  if ((await bump(env, `coach:${clientIp(req)}:${minute}`, 120)) > TRIAGE_PER_MINUTE) return json(req, env, { source: 'template', reason: 'rate_limited' });
  if ((await bump(env, `day:${today()}`, 2 * 86_400)) > LIMITS.globalPerDay) return json(req, env, { source: 'template', reason: 'daily_cap' });
  try {
    const out = await orchestrate(dataset(), { type: 'coach', ...ids }, agentDeps(env));
    await saveTrace(env, out.trace);
    return json(req, env, {
      source: out.draft.source,
      model: out.draft.model ?? null,
      cached: out.draft.cached,
      text: out.draft.text,
      citedSteps: out.draft.citedSteps,
      language: out.draft.language,
      level: out.draft.level,
      trace: out.trace,
    });
  } catch (e) {
    if (e instanceof OrchestratorError) return json(req, env, { error: e.code }, e.code === 'tool_not_allowed' ? 500 : 404);
    throw e;
  }
}


let guideMemo: { at: number; chunks: Chunk[] } | undefined;

/**
 * RapidEye's public partner guide, fetched live and cached (memory for an hour, KV for a day), never stored in the repo.
 * If it cannot be fetched the Copilot still answers from the bundled summaries.
 */
async function loadGuide(env: Env): Promise<Chunk[]> {
  if (guideMemo && Date.now() - guideMemo.at < 3_600_000) return guideMemo.chunks;
  try {
    let md = await env.CACHE.get('guide:v1');
    if (!md) {
      const res = await fetch(GUIDE_URL, { headers: { accept: 'text/markdown, text/plain' }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error(`guide ${res.status}`);
      md = await res.text();
      if (md.length < 5000 || md.length > 600_000) throw new Error('guide size');
      // KV values are capped at 25 MiB; the guide is a few hundred KB.
      await env.CACHE.put('guide:v1', md, { expirationTtl: 86_400 });
    }
    guideMemo = { at: Date.now(), chunks: chunkGuide(md) };
    return guideMemo.chunks;
  } catch {
    return [];
  }
}

let vecMemo: { sig: string; map: Map<string, number[]> } | undefined;
let vecBuilding = false;
/** Last embedding build outcome, shown in /health so a failure is visible instead of silent. */
let vecStatus: { state: 'none' | 'building' | 'ready' | 'failed'; error?: string; at?: number } = { state: 'none' };

/**
 * Embeddings for the guide chunks (Gemini, free tier), built in the background the first time they are missing and cached in KV.
 * Until they exist, or without a Gemini key, the Copilot searches by keywords only.
 */
async function loadVectors(env: Env, ctx: ExecutionContext, chunks: Chunk[]): Promise<Map<string, number[]> | null> {
  if (!env.GEMINI_API_KEY || chunks.length === 0) return null;
  const sig = `${chunks.length}:${chunks.reduce((s, c) => s + c.text.length, 0)}`;
  if (vecMemo?.sig === sig) {
    vecStatus = { state: 'ready', at: vecStatus.at };
    return vecMemo.map;
  }
  try {
    const raw = await env.CACHE.get('guide:vec:v1');
    if (raw) {
      const o = JSON.parse(raw) as { sig: string; v: string };
      if (o.sig === sig) {
        const vs = unpackVectors(o.v);
        if (vs.length === chunks.length) {
          vecMemo = { sig, map: new Map(chunks.map((c, i) => [c.id, vs[i]!])) };
          return vecMemo.map;
        }
      }
    }
  } catch {
    /* rebuild below */
  }
  // After a failure, wait two minutes before trying again, so a rate limit is not hammered.
  const cooling = vecStatus.state === 'failed' && Date.now() - (vecStatus.at ?? 0) < 60_000;
  if (!vecBuilding && !cooling) {
    vecBuilding = true;
    vecStatus = { state: 'building', at: Date.now() };
    ctx.waitUntil(env.CACHE.put('guide:vec:status', JSON.stringify(vecStatus), { expirationTtl: 3600 }).catch(() => undefined));
    const key = env.GEMINI_API_KEY;
    ctx.waitUntil(
      (async () => {
        // The free embedding tier is rate limited, so build in small batches with pauses, save progress, and resume on the next call.
        const BATCH = 8;
        const PAUSE_MS = 4500;
        const started = Date.now();
        let out: number[][] = [];
        try {
          const part = await env.CACHE.get('guide:vec:part');
          if (part) {
            const o = JSON.parse(part) as { sig: string; v: string };
            if (o.sig === sig) out = unpackVectors(o.v);
          }
        } catch {
          out = [];
        }
        while (out.length < chunks.length) {
          if (Date.now() - started > 20_000) {
            // Out of time for this call; the rest continues on the next question or the nightly job.
            vecStatus = { state: 'building', error: `progress ${out.length}/${chunks.length}`, at: Date.now() };
            await env.CACHE.put('guide:vec:status', JSON.stringify(vecStatus), { expirationTtl: 3600 });
            return;
          }
          const next = await embedBatch((u, init) => fetch(u, init), key, chunks.slice(out.length, out.length + BATCH).map(docText));
          out = out.concat(next);
          await env.CACHE.put('guide:vec:part', JSON.stringify({ sig, v: packVectors(out) }), { expirationTtl: 86_400 });
          if (out.length < chunks.length) await new Promise((r) => setTimeout(r, PAUSE_MS));
        }
        await env.CACHE.put('guide:vec:v1', JSON.stringify({ sig, v: packVectors(out) }), { expirationTtl: 2 * 86_400 });
        vecStatus = { state: 'ready', at: Date.now() };
        await env.CACHE.put('guide:vec:status', JSON.stringify(vecStatus), { expirationTtl: 3600 });
      })()
        .catch((e: unknown) => {
          vecStatus = { state: 'failed', error: e instanceof Error ? e.message.slice(0, 160) : 'error', at: Date.now() };
          return env.CACHE.put('guide:vec:status', JSON.stringify(vecStatus), { expirationTtl: 3600 }).catch(() => undefined);
        })
        .finally(() => {
          vecBuilding = false;
        }),
    );
  }
  return null;
}

async function semanticIndex(env: Env, ctx: ExecutionContext, chunks: Chunk[]): Promise<SemanticIndex | undefined> {
  const vectors = await loadVectors(env, ctx, chunks);
  const key = env.GEMINI_API_KEY;
  if (!vectors || !key) return undefined;
  return {
    vectors,
    embedQuery: async (q) => {
      try {
        return normalize((await embedBatch((u, init) => fetch(u, init), key, [queryText(q)]))[0] ?? []);
      } catch {
        return null;
      }
    },
  };
}

/** Support Copilot. The question is untrusted: the orchestrator masks PII and refuses to run a model on an instruction-like question. */
async function handleCopilot(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return json(req, env, { error: 'body_too_large' }, 413);
  let question: string;
  let accountId: string | undefined;
  try {
    const p = JSON.parse(body || '{}') as { question?: unknown; accountId?: unknown };
    if (typeof p.question !== 'string' || p.question.trim().length < 3 || p.question.length > 400) return json(req, env, { error: 'invalid_input' }, 400);
    if (p.accountId !== undefined && (typeof p.accountId !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(p.accountId))) return json(req, env, { error: 'invalid_input' }, 400);
    question = p.question.trim();
    accountId = p.accountId as string | undefined;
  } catch {
    return json(req, env, { error: 'invalid_json' }, 400);
  }
  const minute = Math.floor(Date.now() / 60_000);
  if ((await bump(env, `cop:${clientIp(req)}:${minute}`, 120)) > TRIAGE_PER_MINUTE) return json(req, env, { source: 'template', reason: 'rate_limited' });
  if ((await bump(env, `day:${today()}`, 2 * 86_400)) > LIMITS.globalPerDay) return json(req, env, { source: 'template', reason: 'daily_cap' });
  try {
    const guide = await loadGuide(env);
    const out = await orchestrate(dataset(), { type: 'copilot', question, accountId }, { ...agentDeps(env), extraChunks: guide, rewriteFirst: true, semantic: await semanticIndex(env, ctx, [...runbookChunks(), ...guide]) });
    await saveTrace(env, out.trace);
    return json(req, env, { ...out.result, attempts: undefined, trace: out.trace });
  } catch (e) {
    if (e instanceof OrchestratorError) return json(req, env, { error: e.code }, 404);
    throw e;
  }
}

/** Weekly Rough Edges Report. Themes and ranking come from code; the model writes only the summaries and fixes. */
async function handleInsights(req: Request, env: Env): Promise<Response> {
  const minute = Math.floor(Date.now() / 60_000);
  if ((await bump(env, `ins:${clientIp(req)}:${minute}`, 120)) > TRIAGE_PER_MINUTE) return json(req, env, { source: 'template', reason: 'rate_limited' });
  if ((await bump(env, `day:${today()}`, 2 * 86_400)) > LIMITS.globalPerDay) return json(req, env, { source: 'template', reason: 'daily_cap' });
  const out = await orchestrate(dataset(), { type: 'insights' }, agentDeps(env));
  await saveTrace(env, out.trace);
  return json(req, env, { ...out.result, attempts: undefined, trace: out.trace });
}

/** Integration recipes. The orchestrator re-checks the condition; every action it returns is a dry run or a draft that needs a person. */
async function handleRecipe(req: Request, env: Env): Promise<Response> {
  const body = await readBody(req);
  if (body === null) return json(req, env, { error: 'body_too_large' }, 413);
  let ids: { recipeId: 'finding_critical' | 'step_missed' | 'claim_closing'; accountId: string; subjectId: string };
  try {
    const p = JSON.parse(body || '{}') as Record<string, unknown>;
    const ok = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(v);
    if (!ok(p.accountId) || !ok(p.subjectId) || !['finding_critical', 'step_missed', 'claim_closing'].includes(String(p.recipeId))) return json(req, env, { error: 'invalid_input' }, 400);
    ids = { recipeId: p.recipeId as typeof ids.recipeId, accountId: p.accountId as string, subjectId: p.subjectId as string };
  } catch {
    return json(req, env, { error: 'invalid_json' }, 400);
  }
  const minute = Math.floor(Date.now() / 60_000);
  if ((await bump(env, `rcp:${clientIp(req)}:${minute}`, 120)) > TRIAGE_PER_MINUTE) return json(req, env, { source: 'template', reason: 'rate_limited' });
  if ((await bump(env, `day:${today()}`, 2 * 86_400)) > LIMITS.globalPerDay) return json(req, env, { source: 'template', reason: 'daily_cap' });
  try {
    const out = await orchestrate(dataset(), { type: 'recipe', ...ids }, agentDeps(env));
    await saveTrace(env, out.trace);
    return json(req, env, { recipe: out.recipe, actions: out.actions, requiresApproval: out.requiresApproval, trace: out.trace });
  } catch (e) {
    if (e instanceof OrchestratorError) return json(req, env, { error: e.code }, e.code === 'recipe_condition_not_met' ? 422 : 404);
    throw e;
  }
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });
      if (req.method === 'GET' && url.pathname === '/health') {
        const stored = await env.CACHE.get('guide:vec:status').then((v) => (v ? (JSON.parse(v) as typeof vecStatus) : null)).catch(() => null);
        if (stored && vecStatus.state !== 'ready') vecStatus = stored;
        return json(req, env, { ok: true, agents: ['triage', 'coach', 'copilot', 'insights', 'recipe'], traces: true, llm: { groq: Boolean(env.GROQ_API_KEY), gemini: Boolean(env.GEMINI_API_KEY), workersAi: Boolean(env.AI) }, embeddings: { state: vecStatus.state, ...(vecStatus.error ? { error: vecStatus.error } : {}) } });
      }
      if (req.method === 'GET' && url.pathname === '/usage') {
        const row = await env.DB.prepare(
          "SELECT COUNT(*) AS calls, SUM(CASE WHEN provider != 'template' THEN 1 ELSE 0 END) AS llm FROM draft_log WHERE created_at >= ?1",
        )
          .bind(`${today()}T00:00:00.000Z`)
          .first<{ calls: number; llm: number | null }>();
        const calls = row?.calls ?? 0;
        const llm = row?.llm ?? 0;
        return json(req, env, { calls, llm, fallbacks: calls - llm, cap: LIMITS.globalPerDay });
      }
      if (req.method === 'GET' && url.pathname === '/traces') {
        const rows = await env.DB.prepare(
          'SELECT id, created_at, agent, account_id, provider, model, cached, fell_back, input_tokens, output_tokens, total_ms, injections, pii_masked FROM agent_traces ORDER BY created_at DESC LIMIT 500',
        ).all<Record<string, string | number | null>>();
        return json(req, env, {
          traces: rows.results.map((r) => ({
            id: r.id, at: Date.parse(String(r.created_at)), agent: r.agent, accountId: r.account_id, provider: r.provider, model: r.model,
            cached: r.cached === 1, fellBack: r.fell_back === 1, inputTokens: r.input_tokens, outputTokens: r.output_tokens, totalMs: r.total_ms,
            injectionsCaught: r.injections, piiMasked: r.pii_masked, origin: 'worker',
          })),
        });
      }
      if (req.method === 'GET' && url.pathname === '/events') {
        const rows = await env.DB.prepare('SELECT webhook_id, type, inspection_id, source, received_at FROM webhook_events ORDER BY received_at DESC LIMIT 20').all();
        return json(req, env, { events: rows.results });
      }
      if (req.method === 'POST' && url.pathname === '/mcp') return await handleMcp(req, env);
      if (url.pathname === '/mcp') return json(req, env, { error: 'method_not_allowed' }, 405);
      if (req.method === 'POST' && url.pathname === '/agents/triage') return await handleTriage(req, env);
      if (req.method === 'POST' && url.pathname === '/agents/coach') return await handleCoach(req, env);
      if (req.method === 'POST' && url.pathname === '/agents/copilot') return await handleCopilot(req, env, ctx);
      if (req.method === 'POST' && url.pathname === '/agents/recipe') return await handleRecipe(req, env);
      if (req.method === 'POST' && url.pathname === '/agents/insights') return await handleInsights(req, env);
      if (req.method === 'POST' && url.pathname === '/draft') return await handleDraft(req, env);
      if (req.method === 'POST' && url.pathname === '/webhook') return await handleWebhook(req, env);
      return json(req, env, { error: 'not_found' }, 404);
    } catch {
      return json(req, env, { error: 'internal' }, 500);
    }
  },

  /** Daily housekeeping: drop expired rate-limit counters. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Keep the guide and its embeddings warm so the first question of the day is not keyword-only.
    ctx.waitUntil(loadGuide(env).then((g) => loadVectors(env, ctx, [...runbookChunks(), ...g])).then(() => undefined, () => undefined));
    await env.DB.prepare('DELETE FROM rate_counters WHERE expires_at < ?1').bind(Math.floor(Date.now() / 1000)).run();
  },
};
