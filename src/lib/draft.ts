import { type Alert, draftFactsFor } from './alerts';
import { API_BASE, apiStatus, fetchWithTimeout, isOnline } from './api';
import { renderedToText, renderTemplate, supportsLanguage, type Tone } from './templates';
import type { Language } from './types';
import { validateDraft } from './validate';

export type DraftSource = 'groq' | 'gemini' | 'workers-ai' | 'template';

export interface DraftResult {
  text: string;
  source: DraftSource;
  model?: string;
  cached?: boolean;
}

const SOURCE_LABEL: Record<DraftSource, string> = {
  groq: 'Groq',
  gemini: 'Gemini',
  'workers-ai': 'Workers AI',
  template: 'Template',
};

/** Text for the small "who wrote this" pill, e.g. "Groq · llama-3.1-8b-instant". */
export function sourceLabel(r: DraftResult): string {
  if (r.source === 'template') return 'Template';
  return r.model ? `${SOURCE_LABEL[r.source]} · ${r.model}` : SOURCE_LABEL[r.source];
}

export interface DraftOptions {
  tone: Tone;
  language: Language;
  recipientIndex?: number;
  /** Bypass the Worker's KV cache. */
  regenerate?: boolean;
}

/** The UI never waits longer than this for the LLM layer before showing the template. */
export const DRAFT_CLIENT_TIMEOUT_MS = 8000;

export function templateDraft(alert: Alert, opts: DraftOptions): DraftResult {
  const language = supportsLanguage(alert.type, opts.language) ? opts.language : 'en';
  const text = renderedToText(renderTemplate(alert.type, draftFactsFor(alert, opts.recipientIndex ?? 0), opts.tone, language));
  return { text, source: 'template' };
}

export interface DraftRequestBody {
  alertType: Alert['type'];
  facts: Record<string, string | number>;
  keyFactKeys: string[];
  tone: Tone;
  language: Language;
  regenerate: boolean;
}

export function draftRequestBody(alert: Alert, opts: DraftOptions): DraftRequestBody {
  const language = supportsLanguage(alert.type, opts.language) ? opts.language : 'en';
  return {
    alertType: alert.type,
    facts: draftFactsFor(alert, opts.recipientIndex ?? 0),
    keyFactKeys: alert.keyFactKeys,
    tone: opts.tone,
    language,
    regenerate: Boolean(opts.regenerate),
  };
}

/**
 * One function for both layers. Tries the Worker's free-tier LLM chain when it is reachable,
 * re-validates the reply here too, and otherwise returns the deterministic template. Never throws.
 */
export async function draftFix(alert: Alert, opts: DraftOptions): Promise<DraftResult> {
  const fallback = () => templateDraft(alert, opts);
  try {
    if ((await apiStatus()) !== 'connected' || !isOnline()) return fallback();
    const body = draftRequestBody(alert, opts);
    const res = await fetchWithTimeout(
      `${API_BASE}/draft`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      DRAFT_CLIENT_TIMEOUT_MS,
    );
    if (!res.ok) return fallback();
    const json = (await res.json()) as Partial<DraftResult>;
    if (typeof json.text !== 'string' || !json.source || json.source === 'template') return fallback();
    if (!validateDraft(json.text, body.facts, body.keyFactKeys).ok) return fallback();
    const out: DraftResult = { text: json.text.trim(), source: json.source };
    if (json.model) out.model = json.model;
    if (json.cached) out.cached = true;
    return out;
  } catch {
    return fallback();
  }
}
