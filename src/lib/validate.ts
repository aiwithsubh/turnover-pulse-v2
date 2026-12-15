/**
 * Anti-hallucination check for LLM drafts. Shared by the browser and the Worker.
 * A reply is rejected (and the next provider, or the template, is used) if it fails any check.
 */
export type Facts = Record<string, string | number>;

export const MAX_DRAFT_CHARS = 1200;

const NUMBER_RE = /\d[\d,]*(?:\.\d+)?/g;
const PLACEHOLDER_RE = /\{\{|\}\}|\[[^\]\n]{0,40}\b(name|insert|date|company|your|recipient)\b[^\]\n]{0,40}\]|<[A-Za-z_][^>\n]{0,40}>|\bTBD\b|\bX{2,}\b|\bLorem\b/i;
const REFUSAL_RE = /\b(as an ai|language model|i(?:'|’)m sorry|i am sorry|i (?:can(?:no|')t|cannot|am unable to) (?:help|assist|provide|write|comply))\b/i;
const FENCE_RE = /```|^#{1,6}\s|\*\*/m;

/** Normalise a matched number: drop thousands separators and trailing zero decimals ("1,850.00" -> "1850"). */
export function normaliseNumber(raw: string): string {
  const cleaned = raw.replace(/,/g, '').replace(/\.$/, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? String(n) : cleaned;
}

export function extractNumbers(text: string): string[] {
  return (text.match(NUMBER_RE) ?? []).map(normaliseNumber);
}

/** Every number that appears anywhere in the facts (including inside strings such as "Nov 29" or "3:34"). */
export function allowedNumbers(facts: Facts): Set<string> {
  const set = new Set<string>();
  for (const v of Object.values(facts)) {
    for (const n of extractNumbers(String(v))) set.add(n);
  }
  return set;
}

export type ValidationResult = { ok: true } | { ok: false; reason: string };

export function validateDraft(text: string, facts: Facts, keyFactKeys: string[]): ValidationResult {
  const t = (text ?? '').trim();
  if (t.length === 0) return { ok: false, reason: 'empty' };
  if (t.length > MAX_DRAFT_CHARS) return { ok: false, reason: 'too_long' };
  if (FENCE_RE.test(t)) return { ok: false, reason: 'markdown' };
  if (PLACEHOLDER_RE.test(t)) return { ok: false, reason: 'placeholder' };
  if (REFUSAL_RE.test(t)) return { ok: false, reason: 'refusal' };

  const lower = t.toLowerCase();
  const account = facts.account;
  if (typeof account === 'string' && !lower.includes(account.toLowerCase())) return { ok: false, reason: 'missing_account' };

  const numbersInText = new Set(extractNumbers(t));
  for (const key of keyFactKeys) {
    const v = facts[key];
    if (v === undefined) continue;
    if (typeof v === 'number') {
      if (!numbersInText.has(normaliseNumber(String(v)))) return { ok: false, reason: `missing_key:${key}` };
    } else {
      // Lists such as "Birch Point 4, Heron Bay 11" pass if every item is mentioned.
      const parts = v.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
      if (!parts.every((p) => lower.includes(p))) return { ok: false, reason: `missing_key:${key}` };
    }
  }

  const allowed = allowedNumbers(facts);
  for (const n of numbersInText) {
    if (!allowed.has(n)) return { ok: false, reason: `invented_number:${n}` };
  }
  return { ok: true };
}
