/**
 * Record and replay of model replies. A recording stores the RAW text a provider returned, keyed by a hash of the request.
 * Replay feeds that text back through the same orchestrator, guards and validators, so DEMO_MODE exercises real code and
 * differs from a live run only in where the text came from. Recording needs real provider keys (set in your own shell).
 */
import { sha256Hex, type LLMCompletion, type LLMProvider, type LLMRequest } from './core';
import { ProviderError } from './core';
import type { ProviderName } from './models.config';

export interface Recording {
  key: string;
  role: LLMRequest['role'];
  provider: ProviderName;
  model: string;
  text: string;
  inputTokens?: number;
  outputTokens?: number;
}

export function requestKey(req: LLMRequest): Promise<string> {
  return sha256Hex(`${req.role}\n${req.system}\n${req.user}`);
}

/** Wraps a live provider and hands every successful reply to `sink`. */
export function recordingProvider(inner: LLMProvider, sink: (r: Recording) => void): LLMProvider {
  return {
    name: inner.name,
    enabled: inner.enabled,
    async complete(req, signal): Promise<LLMCompletion> {
      const out = await inner.complete(req, signal);
      sink({ key: await requestKey(req), role: req.role, provider: out.provider, model: out.model, text: out.text, inputTokens: out.inputTokens, outputTokens: out.outputTokens });
      return out;
    },
  };
}

/** Answers from recordings only. A request with no recording fails with a non-retryable error, so the chain falls back to the template. */
export function replayProvider(recordings: Recording[]): LLMProvider {
  const byKey = new Map(recordings.map((r) => [r.key, r]));
  return {
    // Sorted first in the chain; the completion carries the real provider and model that wrote the text.
    name: 'groq',
    enabled: recordings.length > 0,
    async complete(req): Promise<LLMCompletion> {
      const rec = byKey.get(await requestKey(req));
      if (!rec) throw new ProviderError('no_recording', false);
      return { text: rec.text, provider: rec.provider, model: rec.model, inputTokens: rec.inputTokens, outputTokens: rec.outputTokens };
    },
  };
}
