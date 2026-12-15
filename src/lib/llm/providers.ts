/** Concrete free-tier providers behind `LLMProvider`. All I/O is injected (fetch, AI binding), keys come from env only. */
import { ProviderError, type LLMCompletion, type LLMProvider, type LLMRequest } from './core';
import { MODELS, type ProviderName } from './models.config';

function httpError(status: number): ProviderError {
  if (status === 429) return new ProviderError('rate_limited_429', false); // quota: move on, never hammer
  if (status >= 500) return new ProviderError(`http_${status}`, true);
  return new ProviderError(`http_${status}`, false);
}

export interface AiLike {
  run(model: string, input: { messages: { role: string; content: string }[]; max_tokens?: number; temperature?: number }): Promise<unknown>;
}

export interface ProviderEnv {
  fetch: typeof fetch;
  groqKey?: string;
  geminiKey?: string;
  ai?: AiLike;
  /** Optional per-provider model overrides (Worker vars), applied to every role. */
  overrides?: Partial<Record<ProviderName, string>>;
}

export function buildProviders(env: ProviderEnv): LLMProvider[] {
  const model = (role: LLMRequest['role'], p: ProviderName) => env.overrides?.[p] || MODELS[role][p];

  const groq: LLMProvider = {
    name: 'groq',
    enabled: Boolean(env.groqKey),
    async complete(req, signal): Promise<LLMCompletion> {
      const m = model(req.role, 'groq');
      const res = await env.fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        signal,
        headers: { authorization: `Bearer ${env.groqKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: m,
          temperature: req.temperature ?? 0.2,
          max_tokens: req.maxTokens ?? 700,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
        }),
      });
      if (!res.ok) throw httpError(res.status);
      const j = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      return { text: j.choices?.[0]?.message?.content ?? '', provider: 'groq', model: m, inputTokens: j.usage?.prompt_tokens, outputTokens: j.usage?.completion_tokens };
    },
  };

  const gemini: LLMProvider = {
    name: 'gemini',
    enabled: Boolean(env.geminiKey),
    async complete(req, signal): Promise<LLMCompletion> {
      const m = model(req.role, 'gemini');
      const res = await env.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
        method: 'POST',
        signal,
        headers: { 'x-goog-api-key': env.geminiKey ?? '', 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: 'user', parts: [{ text: req.user }] }],
          generationConfig: { temperature: req.temperature ?? 0.2, maxOutputTokens: req.maxTokens ?? 700, responseMimeType: 'application/json' },
        }),
      });
      if (!res.ok) throw httpError(res.status);
      const j = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const text = (j.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
      return { text, provider: 'gemini', model: m, inputTokens: j.usageMetadata?.promptTokenCount, outputTokens: j.usageMetadata?.candidatesTokenCount };
    },
  };

  const workers: LLMProvider = {
    name: 'workers-ai',
    enabled: Boolean(env.ai),
    async complete(req): Promise<LLMCompletion> {
      if (!env.ai) throw new ProviderError('no_binding', false);
      const m = model(req.role, 'workers-ai');
      try {
        const out = (await env.ai.run(m, {
          max_tokens: req.maxTokens ?? 700,
          temperature: req.temperature ?? 0.2,
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
        })) as { response?: string };
        return { text: out?.response ?? '', provider: 'workers-ai', model: m };
      } catch (e) {
        // Includes "daily free allocation used up": on the free plan it fails, it never bills.
        throw new ProviderError(`ai_error:${e instanceof Error ? e.message.slice(0, 60) : 'unknown'}`, false);
      }
    },
  };

  return [groq, gemini, workers];
}
