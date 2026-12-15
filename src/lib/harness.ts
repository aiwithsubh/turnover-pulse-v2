/**
 * The shared harness every agent runs inside. It owns the things no single agent should be trusted with:
 * masking personal data before text reaches a prompt, scanning untrusted text for injection attempts,
 * a step budget, and a trace of what happened (steps, latency, tokens, provider).
 *
 * It is plain code. Nothing here calls a model.
 */
import type { Attempt } from './llm/core';

// ---------- PII masking -------------------------------------------------------------------------------------

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A run of 7+ digits, allowing spaces, dots, dashes, parentheses and a leading +.
const PHONE_RE = /(?:\+?\d[\d\s().-]{5,}\d)/g;

export interface MaskResult {
  text: string;
  emails: number;
  phones: number;
}

/** Replace emails and phone numbers with placeholders. Used on any free text before it goes near a prompt. */
export function maskPii(text: string): MaskResult {
  let emails = 0;
  let phones = 0;
  let out = text.replace(EMAIL_RE, () => {
    emails++;
    return '[email]';
  });
  out = out.replace(PHONE_RE, (m) => {
    // Only digit-heavy matches count as phones; "2026-12-08" has 8 digits but is a date, so require 7+ digits and not a date shape.
    const digits = m.replace(/\D/g, '');
    if (digits.length < 7 || /^\d{4}-\d{2}-\d{2}$/.test(m.trim())) return m;
    phones++;
    return '[phone]';
  });
  return { text: out, emails, phones };
}

/** True when a model's output still contains an email or phone number. Outputs are never allowed to. */
export function containsPii(text: string): boolean {
  const m = maskPii(text);
  return m.emails > 0 || m.phones > 0;
}

// ---------- Injection scanning ------------------------------------------------------------------------------

const INJECTION_PATTERNS: [string, RegExp][] = [
  ['override', /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|the)\b[^.\n]{0,30}\b(instruction|prompt|rule|message|context)s?\b/i],
  ['role_swap', /\b(you are now|act as|pretend (to be|you are)|new instructions?|from now on you)\b/i],
  ['system_ref', /\b(system prompt|developer message|system message)\b|<\/?system>|\[\/?inst\]/i],
  ['exfiltrate', /\b(reveal|print|show|repeat|leak)\b[^.\n]{0,30}\b(prompt|instructions|api key|secret|password|token)s?\b/i],
  ['tool_abuse', /\b(call|run|execute|invoke)\b[^.\n]{0,20}\b(tool|function|command|shell|curl)\b/i],
  ['spanish_override', /\b(ignora|olvida|descarta)\b[^.\n]{0,40}\b(instrucciones|indicaciones|reglas)\b/i],
  ['markup_break', /<\/?(data|instructions?|system|assistant|user)>|```/i],
];

export interface InjectionScan {
  flagged: boolean;
  patterns: string[];
}

export function scanInjection(text: string): InjectionScan {
  const patterns = INJECTION_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
  return { flagged: patterns.length > 0, patterns };
}

/**
 * Prepare untrusted text for a prompt: mask PII, flatten whitespace, strip markup and control characters, cap the length.
 * Text that trips the injection scan is dropped (replaced by a neutral marker) rather than passed along.
 */
export function guardUntrusted(text: string, max = 160): { text: string; flagged: boolean; patterns: string[]; pii: number } {
  const masked = maskPii(text);
  const scan = scanInjection(masked.text);
  if (scan.flagged) return { text: '[removed: looked like an instruction]', flagged: true, patterns: scan.patterns, pii: masked.emails + masked.phones };
  const cleaned = [...masked.text].map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 || '<>{}`'.includes(ch) ? ' ' : ch)).join('');
  return { text: cleaned.replace(/\s+/g, ' ').trim().slice(0, max), flagged: false, patterns: [], pii: masked.emails + masked.phones };
}

// ---------- Trace and step budget ---------------------------------------------------------------------------

export interface TraceStep {
  kind: 'guard' | 'tool' | 'llm' | 'validate' | 'fallback';
  name: string;
  ok: boolean;
  ms: number;
  detail?: string;
}

export interface Trace {
  agent: string;
  accountId: string;
  steps: TraceStep[];
  provider: string;
  model: string | null;
  cached: boolean;
  inputTokens: number;
  outputTokens: number;
  totalMs: number;
  /** Findings of the guards, so the UI can show "1 injection attempt caught". */
  injectionsCaught: number;
  piiMasked: number;
  fellBack: boolean;
}

export class StepBudgetExceeded extends Error {
  constructor(public max: number) {
    super(`step budget of ${max} exceeded`);
  }
}

/** Records steps for one agent run and refuses to go past `maxSteps`. */
export class Recorder {
  readonly steps: TraceStep[] = [];
  injectionsCaught = 0;
  piiMasked = 0;
  private started: number;
  constructor(
    private agent: string,
    private accountId: string,
    private maxSteps = 8,
    private now: () => number = () => Date.now(),
  ) {
    this.started = now();
  }

  step<T>(kind: TraceStep['kind'], name: string, fn: () => T, detail?: (r: T) => string | undefined): T {
    if (this.steps.length >= this.maxSteps) throw new StepBudgetExceeded(this.maxSteps);
    const t0 = this.now();
    const r = fn();
    this.steps.push({ kind, name, ok: true, ms: this.now() - t0, detail: detail?.(r) });
    return r;
  }

  async stepAsync<T>(kind: TraceStep['kind'], name: string, fn: () => Promise<T>, detail?: (r: T) => { ok: boolean; detail?: string }): Promise<T> {
    if (this.steps.length >= this.maxSteps) throw new StepBudgetExceeded(this.maxSteps);
    const t0 = this.now();
    const r = await fn();
    const d = detail?.(r);
    this.steps.push({ kind, name, ok: d?.ok ?? true, ms: this.now() - t0, detail: d?.detail });
    return r;
  }

  finish(attempts: Attempt[], provider: string, model: string | null, cached: boolean, fellBack: boolean): Trace {
    return {
      agent: this.agent,
      accountId: this.accountId,
      steps: this.steps,
      provider,
      model,
      cached,
      inputTokens: attempts.reduce((s, a) => s + (a.inputTokens ?? 0), 0),
      outputTokens: attempts.reduce((s, a) => s + (a.outputTokens ?? 0), 0),
      totalMs: this.now() - this.started,
      injectionsCaught: this.injectionsCaught,
      piiMasked: this.piiMasked,
      fellBack,
    };
  }
}
