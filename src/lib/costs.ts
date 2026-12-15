/**
 * What a run WOULD cost at paid list prices. On the free tiers the real bill is $0; this exists so an FDE can see
 * the unit economics before anyone pays. Only prices read from a provider's own pricing page are listed. A model with
 * no verified price returns null and is shown as "n/a": this file never guesses a number.
 *
 * Gemini prices: https://ai.google.dev/gemini-api/docs/pricing (read 2026-12-15, USD per 1M tokens, text).
 * Groq's pricing page did not render for automated reading, so Groq models are intentionally unpriced here.
 */
export interface Price {
  inputPerM: number;
  outputPerM: number;
  note?: string;
}

export const PRICES: Record<string, Price> = {
  'gemini-3.5-flash-lite': { inputPerM: 0.3, outputPerM: 2.5 },
  'gemini-3.6-flash': { inputPerM: 0.75, outputPerM: 3.75, note: 'introductory price through 2026-12-31; list rises to 1.50 / 7.50 on 2027-01-01' },
};

export function estimateCost(model: string | null, inputTokens: number, outputTokens: number): number | null {
  if (!model) return null;
  const p = PRICES[model];
  if (!p) return null;
  return (inputTokens * p.inputPerM + outputTokens * p.outputPerM) / 1_000_000;
}
