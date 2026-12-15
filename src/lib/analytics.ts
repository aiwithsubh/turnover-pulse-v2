import { DAY_MS } from './generator';
import { indexOf, isEligibleTurnover, safeRatio } from './score';
import type { Dataset, Finding } from './types';

export interface HomeFailureRow {
  propertyId: string;
  name: string;
  inspections: number;
  failed: number;
  tooShort: number;
  failRate: number;
  tooShortRate: number;
  cleaners: string[]; // cleaners who recorded the too-short failures
}

export function homeFailures(ds: Dataset, accountId: string, days = 30): HomeFailureRow[] {
  const idx = indexOf(ds);
  const cleanerName = new Map(ds.cleaners.map((c) => [c.id, c.name]));
  const rows = new Map<string, HomeFailureRow>();
  for (const i of idx.inspectionsByAccount.get(accountId) ?? []) {
    if (i.dayAgo >= days) continue;
    let row = rows.get(i.propertyId);
    if (!row) {
      row = {
        propertyId: i.propertyId,
        name: idx.propertyById.get(i.propertyId)?.name ?? i.propertyId,
        inspections: 0,
        failed: 0,
        tooShort: 0,
        failRate: 0,
        tooShortRate: 0,
        cleaners: [],
      };
      rows.set(i.propertyId, row);
    }
    row.inspections++;
    if (i.status === 'failed') {
      row.failed++;
      if (i.failureReason === 'inspection too short') {
        row.tooShort++;
        const n = cleanerName.get(i.cleanerId);
        if (n && !row.cleaners.includes(n)) row.cleaners.push(n);
      }
    }
  }
  return [...rows.values()]
    .map((r) => ({ ...r, failRate: safeRatio(r.failed, r.inspections, 0), tooShortRate: safeRatio(r.tooShort, r.inspections, 0) }))
    .sort((a, b) => b.failed - a.failed || b.failRate - a.failRate || a.name.localeCompare(b.name));
}

export interface CleanerRow {
  cleanerId: string;
  name: string;
  language: 'en' | 'es';
  inspections: number;
  failed: number;
  failRate: number;
  checklistMisses: number;
}

export function cleanerStats(ds: Dataset, accountId: string, days = 30): CleanerRow[] {
  const idx = indexOf(ds);
  const rows = new Map<string, CleanerRow>();
  for (const c of ds.cleaners) {
    if (c.accountId !== accountId) continue;
    rows.set(c.id, { cleanerId: c.id, name: c.name, language: c.language, inspections: 0, failed: 0, failRate: 0, checklistMisses: 0 });
  }
  for (const i of idx.inspectionsByAccount.get(accountId) ?? []) {
    if (i.dayAgo >= days) continue;
    const r = rows.get(i.cleanerId);
    if (!r) continue;
    r.inspections++;
    if (i.status === 'failed') r.failed++;
    r.checklistMisses += i.checklistCounts.missed;
  }
  return [...rows.values()]
    .map((r) => ({ ...r, failRate: safeRatio(r.failed, r.inspections, 0) }))
    .filter((r) => r.inspections > 0)
    .sort((a, b) => b.failRate - a.failRate || b.inspections - a.inspections);
}

export interface CoveragePoint {
  dayAgo: number;
  date: string;
  turnovers: number;
  inspections: number;
  coverage: number | null; // null when there was nothing to inspect
}

export function shortDate(now: number, dayAgo: number): string {
  return new Date(now - dayAgo * DAY_MS).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Daily coverage over the last `days` days, oldest first. */
export function coverageSeries(ds: Dataset, accountId: string, days = 30): CoveragePoint[] {
  const idx = indexOf(ds);
  const t = new Array<number>(days).fill(0);
  const ins = new Array<number>(days).fill(0);
  for (const tr of idx.turnoversByAccount.get(accountId) ?? []) {
    if (tr.dayAgo < days && isEligibleTurnover(tr, ds)) t[tr.dayAgo] = (t[tr.dayAgo] ?? 0) + 1;
  }
  for (const i of idx.inspectionsByAccount.get(accountId) ?? []) {
    if (i.dayAgo < days) ins[i.dayAgo] = (ins[i.dayAgo] ?? 0) + 1;
  }
  const out: CoveragePoint[] = [];
  for (let d = days - 1; d >= 0; d--) {
    const turnovers = t[d] ?? 0;
    const inspections = ins[d] ?? 0;
    out.push({ dayAgo: d, date: shortDate(ds.now, d), turnovers, inspections, coverage: turnovers > 0 ? safeRatio(inspections, turnovers, 0) : null });
  }
  return out;
}

/** Coverage over a dayAgo range [from, to]. */
export function coverageBetween(ds: Dataset, accountId: string, from: number, to: number): { coverage: number; turnovers: number; inspections: number } {
  const idx = indexOf(ds);
  const turnovers = (idx.turnoversByAccount.get(accountId) ?? []).filter((t) => t.dayAgo >= from && t.dayAgo <= to && isEligibleTurnover(t, ds)).length;
  const inspections = (idx.inspectionsByAccount.get(accountId) ?? []).filter((i) => i.dayAgo >= from && i.dayAgo <= to).length;
  return { coverage: safeRatio(inspections, turnovers, 0), turnovers, inspections };
}

export const CLAIM_WINDOW_DAYS = 14;

/** New, un-actioned damage still inside the 14-day Airbnb / Vrbo claim window. */
export function claimableFindings(ds: Dataset, accountId?: string): Finding[] {
  return ds.findings.filter(
    (f) =>
      (accountId === undefined || f.accountId === accountId) &&
      f.category === 'damage' &&
      f.comparison === 'new' &&
      !f.actioned &&
      f.detectedDaysAgo <= CLAIM_WINDOW_DAYS,
  );
}

export function damageDollarsAtRisk(ds: Dataset, accountId?: string): number {
  return claimableFindings(ds, accountId).reduce((s, f) => s + f.estimatedCost, 0);
}

export function inspectionsLast24h(ds: Dataset, accountId?: string): number {
  return ds.inspections.filter((i) => (accountId === undefined || i.accountId === accountId) && ds.now - i.createdAt <= DAY_MS && i.createdAt <= ds.now).length;
}

export function baselineCoverage(ds: Dataset, accountId: string): { baselined: number; homes: number } {
  const props = ds.properties.filter((p) => p.accountId === accountId);
  return { baselined: props.filter((p) => p.baselineCount > 0).length, homes: props.length };
}
