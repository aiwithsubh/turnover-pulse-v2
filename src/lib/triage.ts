/**
 * Triage: turn a pile of un-actioned findings into "Today's 10". All plain code, no model.
 * The priority score is a sum of visible parts so the UI can show why something ranks where it does.
 * Repeat findings (same home, same room, same category) are grouped, and the group ranks as one item.
 */
import { CLAIM_WINDOW_DAYS } from './analytics';
import { healthScore, indexOf } from './score';
import type { Dataset, Finding, FindingCategory, FindingSeverity } from './types';

export const TRIAGE = {
  /** Findings older than this are no longer worth triaging. */
  maxAgeDays: 30,
  topN: 10,
  severityPoints: { MAJOR: 40, MODERATE: 22, MINOR: 8 } as Record<FindingSeverity, number>,
  /** Money: 1 point per $100 of estimated cost, capped. */
  moneyCap: 30,
  moneyPerPoint: 100,
  /** Claim urgency: up to this many points as the 14-day window runs out. Only for claimable, still-open findings. */
  claimMax: 25,
  repeatPerExtra: 3,
  repeatCap: 10,
  recencyDays: 1,
  recencyPoints: 5,
  atRiskPoints: 5,
  renewalPoints: 3,
  renewalDays: 60,
  /** Pre-existing damage is not new, so it ranks lower. */
  preExistingFactor: 0.3,
} as const;

export interface PriorityBreakdown {
  severity: number;
  money: number;
  claim: number;
  repeat: number;
  recency: number;
  context: number;
}

export interface TriageGroup {
  id: string;
  accountId: string;
  accountName: string;
  propertyId: string;
  propertyName: string;
  room: string;
  category: FindingCategory;
  severity: FindingSeverity;
  findingIds: string[];
  count: number;
  estimatedCost: number;
  /** The finding to open as the evidence packet (the costliest claimable one, else the costliest). */
  leadFindingId: string;
  leadDescription: string;
  claimable: boolean;
  /** Days left in the claim window for the lead claimable finding, or null when not claimable / already closed. */
  claimDaysLeft: number | null;
  priority: number;
  breakdown: PriorityBreakdown;
  /** Deterministic one-liner. The Triage Agent may rewrite it; this is also the fallback. */
  why: string;
}

export interface AccountContext {
  atRisk: boolean;
  renewalSoon: boolean;
}

const SEVERITY_ORDER: Record<FindingSeverity, number> = { MINOR: 0, MODERATE: 1, MAJOR: 2 };

export function accountContext(ds: Dataset): Map<string, AccountContext> {
  const out = new Map<string, AccountContext>();
  for (const a of ds.accounts) {
    out.set(a.id, { atRisk: healthScore(ds, a.id).status === 'at_risk', renewalSoon: a.renewalInDays <= TRIAGE.renewalDays });
  }
  return out;
}

/** Days left to file a damage claim, or null when the finding is not claimable or the window has closed. */
export function claimDaysLeft(f: Pick<Finding, 'claimable' | 'status' | 'detectedDaysAgo'>): number | null {
  if (!f.claimable || f.status !== 'new') return null;
  const left = CLAIM_WINDOW_DAYS - f.detectedDaysAgo;
  return left >= 0 ? left : null;
}

export function findingScore(f: Finding, groupSize: number, ctx: AccountContext | undefined): { total: number; parts: PriorityBreakdown } {
  const severity = TRIAGE.severityPoints[f.severity];
  const money = Math.min(TRIAGE.moneyCap, f.estimatedCost / TRIAGE.moneyPerPoint);
  const left = claimDaysLeft(f);
  const claim = left === null ? 0 : TRIAGE.claimMax * (1 - left / CLAIM_WINDOW_DAYS);
  const repeat = Math.min(TRIAGE.repeatCap, TRIAGE.repeatPerExtra * Math.max(0, groupSize - 1));
  const recency = f.detectedDaysAgo <= TRIAGE.recencyDays ? TRIAGE.recencyPoints : 0;
  const context = (ctx?.atRisk ? TRIAGE.atRiskPoints : 0) + (ctx?.renewalSoon ? TRIAGE.renewalPoints : 0);
  const factor = f.comparison === 'pre_existing' ? TRIAGE.preExistingFactor : 1;
  const parts: PriorityBreakdown = { severity: severity * factor, money: money * factor, claim: claim * factor, repeat, recency, context };
  const total = parts.severity + parts.money + parts.claim + parts.repeat + parts.recency + parts.context;
  return { total, parts };
}

function groupKey(f: Finding): string {
  return [f.accountId, f.propertyId, f.room, f.category].join('|');
}

function usd(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

function whyTemplate(g: Omit<TriageGroup, 'why'>): string {
  const kind = g.category.replace('_', ' ');
  const what = g.count > 1 ? `${g.count} ${kind} findings in the ${g.room} at ${g.propertyName}` : `${g.severity.toLowerCase()} ${kind} finding in the ${g.room} at ${g.propertyName}`;
  const parts = [`${what}, estimated ${usd(g.estimatedCost)}`];
  if (g.claimDaysLeft !== null) parts.push(`${g.claimDaysLeft} ${g.claimDaysLeft === 1 ? 'day' : 'days'} left to claim`);
  return parts.join('. ') + '.';
}

export interface TriageOptions {
  accountId?: string;
  limit?: number;
  maxAgeDays?: number;
}

/** All open finding groups, highest priority first. Open = status `new` and recent. */
export function triageGroups(ds: Dataset, opts: TriageOptions = {}): TriageGroup[] {
  const idx = indexOf(ds);
  const ctx = accountContext(ds);
  const maxAge = opts.maxAgeDays ?? TRIAGE.maxAgeDays;
  const open = ds.findings.filter((f) => f.status === 'new' && f.detectedDaysAgo <= maxAge && (opts.accountId === undefined || f.accountId === opts.accountId));

  const buckets = new Map<string, Finding[]>();
  for (const f of open) {
    const k = groupKey(f);
    const b = buckets.get(k);
    if (b) b.push(f);
    else buckets.set(k, [f]);
  }

  const groups: TriageGroup[] = [];
  for (const members of buckets.values()) {
    const scored = members.map((f) => ({ f, s: findingScore(f, members.length, ctx.get(f.accountId)) }));
    scored.sort((a, b) => b.s.total - a.s.total || a.f.id.localeCompare(b.f.id));
    const top = scored[0];
    if (!top) continue;
    const claimables = members.filter((f) => claimDaysLeft(f) !== null).sort((a, b) => b.estimatedCost - a.estimatedCost);
    const lead = claimables[0] ?? [...members].sort((a, b) => b.estimatedCost - a.estimatedCost)[0] ?? top.f;
    const account = idx.accountById.get(top.f.accountId);
    const prop = idx.propertyById.get(top.f.propertyId);
    const severity = members.reduce<FindingSeverity>((m, f) => (SEVERITY_ORDER[f.severity] > SEVERITY_ORDER[m] ? f.severity : m), 'MINOR');
    const base: Omit<TriageGroup, 'why'> = {
      id: `g_${top.f.id}`,
      accountId: top.f.accountId,
      accountName: account?.name ?? top.f.accountId,
      propertyId: top.f.propertyId,
      propertyName: prop?.name ?? top.f.propertyId,
      room: top.f.room,
      category: top.f.category,
      severity,
      findingIds: scored.map((x) => x.f.id),
      count: members.length,
      estimatedCost: members.reduce((s, f) => s + f.estimatedCost, 0),
      leadFindingId: lead.id,
      leadDescription: lead.description,
      claimable: claimables.length > 0,
      claimDaysLeft: claimables[0] ? claimDaysLeft(claimables[0]) : null,
      priority: Math.round(top.s.total * 10) / 10,
      breakdown: top.s.parts,
    };
    groups.push({ ...base, why: whyTemplate(base) });
  }
  groups.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return opts.limit === undefined ? groups : groups.slice(0, opts.limit);
}

/** "Today's 10": the ten groups worth a person's attention first. */
export function todaysTen(ds: Dataset, accountId?: string): TriageGroup[] {
  return triageGroups(ds, { accountId, limit: TRIAGE.topN });
}

/** How many open findings the queue cuts down, for the "312 findings → Today's 10" line. */
export function openFindingCount(ds: Dataset, accountId?: string): number {
  return ds.findings.filter((f) => f.status === 'new' && f.detectedDaysAgo <= TRIAGE.maxAgeDays && (accountId === undefined || f.accountId === accountId)).length;
}
