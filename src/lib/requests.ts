/**
 * Customer requests: classify each into a theme from its text (rules, not a model), then tag it one-off or many-customer.
 * A theme seen at 2+ different accounts in the window is many-customer and feeds the weekly Rough Edges Report.
 * Counting and ranking are code. The Insights Agent only writes the evidence summary and the proposed fix.
 */
import { REQUESTS, type CustomerRequest, type Theme } from '../data/requests';
import { tokenize } from './rag';

export const THEME_LABEL: Record<Theme, string> = {
  upload_low_bandwidth: 'Uploads fail on low bandwidth',
  slack_unmapped: 'Slack channel unmapped',
  task_link_missing: 'Recording link missing on a task type',
  blurry_baseline: 'Baseline recordings too dark or blurry',
  report_email_bounce: 'Report emails not delivered',
  lighting_false_positive: 'Lighting causes false positives',
  billing: 'Billing question',
  other: 'Other',
};

/** Product-side themes are an engineering problem when many customers hit them. Others are account setup or support work. */
export const PRODUCT_THEMES: ReadonlySet<Theme> = new Set<Theme>(['upload_low_bandwidth', 'blurry_baseline', 'lighting_false_positive']);

const LEXICON: Record<Exclude<Theme, 'other'>, string[]> = {
  upload_low_bandwidth: ['upload', 'signal', 'wifi', 'connection', 'bandwidth', 'remote', 'cell', 'stuck'],
  slack_unmapped: ['slack', 'channel', 'unmapped'],
  task_link_missing: ['task', 'link', 'pms', 'coverage'],
  blurry_baseline: ['baseline', 'blurry', 'focus', 'dark'],
  report_email_bounce: ['bounced', 'email', 'recipient', 'delivered', 'report'],
  lighting_false_positive: ['lighting', 'shadow', 'false', 'dismiss'],
  billing: ['invoice', 'billing'],
};

export function classifyRequest(text: string): Theme {
  const toks = new Set(tokenize(text));
  let best: Theme = 'other';
  let bestHits = 1; // at least two keyword hits to leave "other"
  for (const [theme, words] of Object.entries(LEXICON) as [Exclude<Theme, 'other'>, string[]][]) {
    const hits = words.filter((w) => toks.has(tokenize(w)[0] ?? w)).length;
    if (hits > bestHits) {
      best = theme;
      bestHits = hits;
    }
  }
  return best;
}

export interface ThemeGroup {
  theme: Theme;
  label: string;
  product: boolean;
  requests: number;
  accounts: string[];
  /** Homes affected, counting each account once at its largest reported number. */
  homes: number;
  manyCustomer: boolean;
  /** The most recent day a request in this theme came in, as days ago. */
  latestDaysAgo: number;
  requestIds: string[];
}

export const WINDOW_DAYS = 30;

export function themeGroups(requests: CustomerRequest[] = REQUESTS, windowDays = WINDOW_DAYS): ThemeGroup[] {
  const by = new Map<Theme, CustomerRequest[]>();
  for (const r of requests) {
    if (r.daysAgo >= windowDays) continue;
    const t = classifyRequest(r.text);
    const b = by.get(t);
    if (b) b.push(r);
    else by.set(t, [r]);
  }
  const groups: ThemeGroup[] = [];
  for (const [theme, rs] of by) {
    const accounts = [...new Set(rs.map((r) => r.accountId))].sort();
    const perAccount = new Map<string, number>();
    for (const r of rs) perAccount.set(r.accountId, Math.max(perAccount.get(r.accountId) ?? 0, r.homes));
    groups.push({
      theme,
      label: THEME_LABEL[theme],
      product: PRODUCT_THEMES.has(theme),
      requests: rs.length,
      accounts,
      homes: [...perAccount.values()].reduce((s, v) => s + v, 0),
      manyCustomer: theme !== 'other' && accounts.length >= 2,
      latestDaysAgo: Math.min(...rs.map((r) => r.daysAgo)),
      requestIds: rs.map((r) => r.id),
    });
  }
  // Rank by customers affected, then homes, then volume.
  return groups.sort((a, b) => b.accounts.length - a.accounts.length || b.homes - a.homes || b.requests - a.requests || a.theme.localeCompare(b.theme));
}

/** The Rough Edges list: many-customer themes only, ranked. */
export function roughEdges(requests: CustomerRequest[] = REQUESTS): ThemeGroup[] {
  return themeGroups(requests).filter((g) => g.manyCustomer);
}

export function tagFor(request: CustomerRequest, groups: ThemeGroup[] = themeGroups()): 'many-customer' | 'one-off' {
  const g = groups.find((x) => x.theme === classifyRequest(request.text));
  return g?.manyCustomer ? 'many-customer' : 'one-off';
}
