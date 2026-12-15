/**
 * Provider-agnostic LLM core: `LLMProvider` interface, token-bucket limiter, input-hash cache,
 * JSON extraction, and `generateJSON`, which walks the provider chain and only returns output that passed
 * the caller's schema validator. Pure TypeScript with injected I/O, so the same code runs in the Worker and in tests.
 */
import { MODELS, PROVIDER_ORDER, RPM_BUDGET, type ProviderName, type Role } from './models.config';

export interface LLMRequest {
  role: Role;
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
}

export interface LLMCompletion {
  text: string;
  provider: ProviderName;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
}

export class ProviderError extends Error {
  constructor(
    public reason: string,
    public retryable: boolean,
  ) {
    super(reason);
  }
}

export interface LLMProvider {
  readonly name: ProviderName;
  /** False when no key or binding is configured, so the chain skips it without a call. */
  readonly enabled: boolean;
  complete(req: LLMRequest, signal: AbortSignal): Promise<LLMCompletion>;
}

export type Validated<T> = { ok: true; value: T } | { ok: false; reason: string };
export type Validator<T> = (raw: unknown) => Validated<T>;

export interface Attempt {
  provider: ProviderName | 'cache';
  model?: string;
  ok: boolean;
  reason?: string;
  ms: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface GenerateOk<T> {
  ok: true;
  value: T;
  provider: ProviderName | 'cache';
  model: string;
  cached: boolean;
  attempts: Attempt[];
}
export interface GenerateFail {
  ok: false;
  attempts: Attempt[];
}

export interface CacheStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
}

/** Token bucket per provider. Injectable clock. `take` returns false when the budget is spent. */
export class TokenLimiter {
  private state = new Map<string, { tokens: number; at: number }>();
  constructor(
    private budget: Record<string, number> = RPM_BUDGET,
    private now: () => number = () => Date.now(),
  ) {}
  take(key: string): boolean {
    const cap = this.budget[key] ?? 10;
    const t = this.now();
    const s = this.state.get(key) ?? { tokens: cap, at: t };
    const refilled = Math.min(cap, s.tokens + ((t - s.at) / 60_000) * cap);
    if (refilled < 1) {
      this.state.set(key, { tokens: refilled, at: t });
      return false;
    }
    this.state.set(key, { tokens: refilled - 1, at: t });
    return true;
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Pull the first JSON object out of a model reply, tolerating code fences and leading prose. */
export function extractJson(text: string): unknown {
  const t = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  const body = fenced?.[1] ?? t;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no_json');
  return JSON.parse(body.slice(start, end + 1));
}

export interface GenerateDeps {
  providers: LLMProvider[];
  limiter?: TokenLimiter;
  cache?: CacheStore;
  cacheTtlSeconds?: number;
  timeoutMs?: number;
  /** Whole-call budget across providers. */
  budgetMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

async function withTimeout<T>(ms: number, fn: (s: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new ProviderError('timeout', true));
    }, ms);
  });
  try {
    return await Promise.race([fn(ctrl.signal), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function cacheKeyFor(req: LLMRequest, schemaId: string): Promise<string> {
  return sha256Hex(JSON.stringify([schemaId, req.role, req.system, req.user, req.temperature ?? 0]));
}

/**
 * Walk the chain Groq -> Gemini -> Workers AI. Per provider: skip if disabled or locally rate-limited;
 * one retry with jitter on timeout/5xx; a 429 or an invalid reply moves on at once. A reply is only returned
 * if it parses as JSON AND passes `validate`. Successful results are cached by input hash.
 */
export async function generateJSON<T>(req: LLMRequest, validate: Validator<T>, schemaId: string, deps: GenerateDeps): Promise<GenerateOk<T> | GenerateFail> {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts: Attempt[] = [];
  const started = now();
  const budget = deps.budgetMs ?? 20_000;
  const perCall = deps.timeoutMs ?? 8_000;

  let key = '';
  if (deps.cache) {
    key = await cacheKeyFor(req, schemaId);
    const hit = await deps.cache.get(key).catch(() => null);
    if (hit) {
      try {
        // The raw parsed reply is cached and re-validated on read, so a stricter validator later never serves stale output.
        const stored = JSON.parse(hit) as { value: unknown; provider: ProviderName; model: string };
        const v = validate(stored.value);
        if (v.ok) {
          attempts.push({ provider: 'cache', ok: true, ms: 0 });
          return { ok: true, value: v.value, provider: stored.provider, model: stored.model, cached: true, attempts };
        }
      } catch {
        /* a bad cache entry is ignored */
      }
    }
  }

  const ordered = [...deps.providers].sort((a, b) => PROVIDER_ORDER.indexOf(a.name) - PROVIDER_ORDER.indexOf(b.name));
  for (const p of ordered) {
    if (!p.enabled) continue;
    for (let n = 0; n < 2; n++) {
      const remaining = budget - (now() - started);
      if (remaining < 500) {
        attempts.push({ provider: p.name, ok: false, reason: 'budget_exhausted', ms: 0 });
        return { ok: false, attempts };
      }
      if (deps.limiter && !deps.limiter.take(p.name)) {
        attempts.push({ provider: p.name, model: MODELS[req.role][p.name], ok: false, reason: 'local_rate_limit', ms: 0 });
        break;
      }
      const t0 = now();
      try {
        const done = await withTimeout(Math.min(perCall, remaining), (s) => p.complete(req, s));
        let parsed: unknown;
        try {
          parsed = extractJson(done.text);
        } catch {
          attempts.push({ provider: p.name, model: done.model, ok: false, reason: 'invalid:not_json', ms: now() - t0, inputTokens: done.inputTokens, outputTokens: done.outputTokens });
          break;
        }
        const v = validate(parsed);
        if (!v.ok) {
          attempts.push({ provider: p.name, model: done.model, ok: false, reason: `invalid:${v.reason}`, ms: now() - t0, inputTokens: done.inputTokens, outputTokens: done.outputTokens });
          break;
        }
        attempts.push({ provider: p.name, model: done.model, ok: true, ms: now() - t0, inputTokens: done.inputTokens, outputTokens: done.outputTokens });
        if (deps.cache) await deps.cache.put(key, JSON.stringify({ value: parsed, provider: done.provider, model: done.model }), deps.cacheTtlSeconds ?? 7 * 86_400).catch(() => undefined);
        return { ok: true, value: v.value, provider: done.provider, model: done.model, cached: false, attempts };
      } catch (e) {
        const err = e instanceof ProviderError ? e : new ProviderError('network', true);
        attempts.push({ provider: p.name, model: MODELS[req.role][p.name], ok: false, reason: err.reason, ms: now() - t0 });
        if (!err.retryable || n === 1) break;
        await sleep(150 + Math.floor(Math.random() * 350));
      }
    }
  }
  return { ok: false, attempts };
}
