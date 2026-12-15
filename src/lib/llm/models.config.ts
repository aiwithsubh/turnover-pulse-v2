/**
 * The one place model IDs live, one per role. Checked against each provider's docs on 2026-12-15.
 * Free tiers only: Groq, Gemini, and Workers AI as a third fallback. Nothing here uses a paid model.
 *
 * - Groq:    https://console.groq.com/docs/models         (limits: /docs/rate-limits; free plan e.g. gpt-oss-120b 10 RPM, 100 RPD, 8K TPM)
 * - Gemini:  https://ai.google.dev/gemini-api/docs/models (free tier: "Free of charge" on 3.5 Flash-Lite and 3.6 Flash)
 * - Workers: https://developers.cloudflare.com/workers-ai/models/ (free plan: 10,000 neurons/day, then calls fail, never bill)
 *
 * Roles: fast = classification and one-liners, draft = customer-facing text, reasoning = weekly report,
 * judge = eval grading, embed = retrieval (M5).
 */
export type Role = 'fast' | 'draft' | 'reasoning' | 'judge';
export type ProviderName = 'groq' | 'gemini' | 'workers-ai';

export const MODELS: Record<Role, Record<ProviderName, string>> = {
  fast: { groq: 'llama-3.1-8b-instant', gemini: 'gemini-3.5-flash-lite', 'workers-ai': '@cf/meta/llama-3.2-3b-instruct' },
  draft: { groq: 'llama-3.3-70b-versatile', gemini: 'gemini-3.5-flash-lite', 'workers-ai': '@cf/meta/llama-3.2-3b-instruct' },
  reasoning: { groq: 'openai/gpt-oss-120b', gemini: 'gemini-3.6-flash', 'workers-ai': '@cf/meta/llama-3.2-3b-instruct' },
  judge: { groq: 'llama-3.3-70b-versatile', gemini: 'gemini-3.6-flash', 'workers-ai': '@cf/meta/llama-3.2-3b-instruct' },
};

export const EMBED_MODEL = 'gemini-embedding-2';

/** Conservative requests-per-minute budgets, kept under each free tier so one burst cannot get the key throttled. */
export const RPM_BUDGET: Record<ProviderName, number> = { groq: 8, gemini: 8, 'workers-ai': 20 };

/** Preferred order. A 429 or invalid reply moves to the next provider. */
export const PROVIDER_ORDER: ProviderName[] = ['groq', 'gemini', 'workers-ai'];
