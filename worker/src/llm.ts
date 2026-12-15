import { validateDraft, type Facts } from '../../src/lib/validate';
import { LIMITS, MODELS, SYSTEM_PROMPT } from './config';

export type Provider = 'groq' | 'gemini' | 'workers-ai';
export type AlertType = 'recording_failures' | 'coverage_drop' | 'claim_clock' | 'stalled_onboarding' | 'expansion';

export interface DraftInput {
  alertType: AlertType;
  facts: Facts;
  keyFactKeys: string[];
  tone: 'friendly' | 'direct';
  language: 'en' | 'es';
}

export interface Attempt {
  provider: Provider;
  ok: boolean;
  reason?: string;
  ms: number;
}

export interface ChainResult {
  text?: string;
  provider?: Provider;
  model?: string;
  attempts: Attempt[];
}

/** Minimal shape of the Workers AI binding we use (keeps tests free of Cloudflare types). */
export interface AiLike {
  run(model: string, input: { messages: { role: string; content: string }[]; max_tokens?: number; temperature?: number }): Promise<unknown>;
}

export interface ChainDeps {
  fetch: typeof fetch;
  ai?: AiLike;
  groqKey?: string;
  geminiKey?: string;
  models?: Partial<Record<'groq' | 'gemini' | 'workersAi', string>>;
  providerTimeoutMs?: number;
  chainBudgetMs?: number;
  /** Injectable for tests (retry jitter). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const PURPOSE: Record<AlertType, string> = {
  recording_failures:
    'A short coaching note to the cleaner named in cleanerName. Their inspection recordings stop too early and fail as "inspection too short". Encourage them to keep recording until every room on the checklist is covered.',
  coverage_drop:
    'An email to the ops lead (opsLeadFirstName). Inspection coverage dropped. Ask whether the recording link is attached to the newTaskType task type in their PMS.',
  claim_clock:
    'An email to the ops lead (opsLeadFirstName) urging them to file the damage claim before the deadline, summarising the finding, stay dates, evidence and estimated cost.',
  stalled_onboarding:
    'An email to the ops lead (opsLeadFirstName) offering a walkthrough and a call of callMinutes minutes to finish recording baselines for the remaining homes.',
  expansion:
    'An email to the ops lead (opsLeadFirstName) suggesting the upgradeTier tier (adds video inspections and owner reports), using their own numbers.',
};

export function buildUserPrompt(input: DraftInput): string {
  const lang = input.language === 'es' ? 'Spanish' : 'English';
  const must = input.keyFactKeys.filter((k) => input.facts[k] !== undefined).map((k) => `${k}=${String(input.facts[k])}`);
  return [
    `Task: ${PURPOSE[input.alertType]}`,
    `Language: ${lang}. Tone: ${input.tone === 'direct' ? 'direct and brief' : 'friendly and warm'}.`,
    `You must mention the account name (${String(input.facts.account)}) and these facts exactly: ${must.join('; ')}.`,
    'Write numbers as digits, exactly as given. No subject line, no markdown, no placeholders, no signature name.',
    `Facts (JSON): ${JSON.stringify(input.facts)}`,
  ].join('\n');
}

class ProviderError extends Error {
  constructor(
    public reason: string,
    public retryable: boolean,
  ) {
    super(reason);
  }
}

async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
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

function httpError(status: number): ProviderError {
  if (status === 429) return new ProviderError('rate_limited_429', false); // quota: move on, don't hammer
  if (status >= 500) return new ProviderError(`http_${status}`, true);
  return new ProviderError(`http_${status}`, false);
}

async function callGroq(deps: ChainDeps, model: string, input: DraftInput, signal: AbortSignal): Promise<string> {
  const res = await deps.fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: { authorization: `Bearer ${deps.groqKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      max_tokens: LIMITS.maxOutputTokens,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(input) },
      ],
    }),
  });
  if (!res.ok) throw httpError(res.status);
  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return json.choices?.[0]?.message?.content ?? '';
}

async function callGemini(deps: ChainDeps, model: string, input: DraftInput, signal: AbortSignal): Promise<string> {
  const res = await deps.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    signal,
    headers: { 'x-goog-api-key': deps.geminiKey ?? '', 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: buildUserPrompt(input) }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: LIMITS.maxOutputTokens },
    }),
  });
  if (!res.ok) throw httpError(res.status);
  const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
  return (json.candidates?.[0]?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('');
}

async function callWorkersAi(deps: ChainDeps, model: string, input: DraftInput): Promise<string> {
  if (!deps.ai) throw new ProviderError('no_binding', false);
  try {
    const out = (await deps.ai.run(model, {
      max_tokens: LIMITS.maxOutputTokens,
      temperature: 0.4,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(input) },
      ],
    })) as { response?: string };
    return out?.response ?? '';
  } catch (e) {
    // Includes the "daily free allocation used up" error: on the Free plan it fails, it never bills.
    throw new ProviderError(`ai_error:${e instanceof Error ? e.message.slice(0, 60) : 'unknown'}`, false);
  }
}

/** Tidy model output: trim, drop wrapping quotes and a leading "Subject:" line the model may add anyway. */
export function cleanReply(text: string): string {
  let t = text.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith('“') && t.endsWith('”'))) t = t.slice(1, -1).trim();
  return t;
}

/**
 * Try Groq, then Gemini, then Workers AI. Each provider gets one retry with jitter on timeouts / 5xx.
 * A 429 (quota) or an invalid reply moves straight to the next provider. If all fail, the caller
 * returns the template. The whole chain stays inside `chainBudgetMs`.
 */
export async function runChain(input: DraftInput, deps: ChainDeps): Promise<ChainResult> {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  const budget = deps.chainBudgetMs ?? LIMITS.chainBudgetMs;
  const perAttempt = deps.providerTimeoutMs ?? LIMITS.providerTimeoutMs;
  const models = { ...MODELS, ...Object.fromEntries(Object.entries(deps.models ?? {}).filter(([, v]) => Boolean(v))) } as typeof MODELS;
  const attempts: Attempt[] = [];

  const providers: { name: Provider; model: string; enabled: boolean; call: (signal: AbortSignal) => Promise<string> }[] = [
    { name: 'groq', model: models.groq, enabled: Boolean(deps.groqKey), call: (s) => callGroq(deps, models.groq, input, s) },
    { name: 'gemini', model: models.gemini, enabled: Boolean(deps.geminiKey), call: (s) => callGemini(deps, models.gemini, input, s) },
    { name: 'workers-ai', model: models.workersAi, enabled: Boolean(deps.ai), call: () => callWorkersAi(deps, models.workersAi, input) },
  ];

  for (const p of providers) {
    if (!p.enabled) continue;
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = budget - (now() - started);
      if (remaining < 500) {
        attempts.push({ provider: p.name, ok: false, reason: 'budget_exhausted', ms: 0 });
        return { attempts };
      }
      const t0 = now();
      try {
        const raw = await withTimeout(Math.min(perAttempt, remaining), p.call);
        const text = cleanReply(raw);
        const v = validateDraft(text, input.facts, input.keyFactKeys);
        if (!v.ok) {
          attempts.push({ provider: p.name, ok: false, reason: `invalid:${v.reason}`, ms: now() - t0 });
          break; // a bad reply is not retried on the same provider
        }
        attempts.push({ provider: p.name, ok: true, ms: now() - t0 });
        return { text, provider: p.name, model: p.model, attempts };
      } catch (e) {
        const err = e instanceof ProviderError ? e : new ProviderError('network', true);
        attempts.push({ provider: p.name, ok: false, reason: err.reason, ms: now() - t0 });
        if (!err.retryable || attempt === 1) break;
        await sleep(150 + Math.floor(Math.random() * 350)); // jitter
      }
    }
  }
  return { attempts };
}
