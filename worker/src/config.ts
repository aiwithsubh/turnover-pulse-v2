/**
 * LLM provider config: the single place model IDs live.
 * Checked against each provider's docs on 2026-12-08. All are fast, non-reasoning instruction models
 * available on a free tier with no billing attached. Each can be overridden with a Worker var.
 *
 * - Groq:        https://console.groq.com/docs/models
 * - Gemini:      https://ai.google.dev/gemini-api/docs/models  (free tier: "Free of charge")
 * - Workers AI:  https://developers.cloudflare.com/workers-ai/models/
 *                Free plan: 10,000 neurons/day; beyond that calls fail with an error (no charge).
 */
export const MODELS = {
  groq: 'llama-3.1-8b-instant',
  gemini: 'gemini-3.5-flash-lite',
  workersAi: '@cf/meta/llama-3.2-3b-instruct',
} as const;

export const LIMITS = {
  /** Per-provider attempt timeout. */
  providerTimeoutMs: 6000,
  /** Whole chain must finish inside this, so the browser (8 s budget) still gets an answer. */
  chainBudgetMs: 7000,
  /** Draft calls per IP per minute. */
  perIpPerMinute: 10,
  /** Draft calls per day, all users (keeps us far inside every free tier). */
  globalPerDay: 300,
  /** Webhook deliveries per IP per minute. */
  webhookPerIpPerMinute: 60,
  /** Request body cap. */
  maxBodyBytes: 64 * 1024,
  /** KV cache lifetime for validated drafts. */
  cacheTtlSeconds: 7 * 24 * 3600,
  maxOutputTokens: 400,
} as const;

export const SYSTEM_PROMPT =
  'You are a customer success engineer at an AI inspection company. Write a concise, warm, specific message using ONLY the facts provided. Do not invent numbers, names or dates. Max 140 words. Return plain text.';
