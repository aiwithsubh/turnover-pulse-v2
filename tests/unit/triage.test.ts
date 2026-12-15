import { describe, expect, it } from 'vitest';
import { claimDaysLeft, findingScore, openFindingCount, todaysTen, TRIAGE, triageGroups } from '../../src/lib/triage';
import { actOnFindings } from '../../src/lib/far';
import type { Finding } from '../../src/lib/types';
import { seeded } from './fixtures';

function f(over: Partial<Finding>): Finding {
  return {
    id: 'f1',
    inspectionId: 'i',
    accountId: 'a',
    propertyId: 'p',
    description: 'd',
    room: 'Kitchen',
    severity: 'MODERATE',
    category: 'damage',
    comparison: 'new',
    evidence: { before: [], after: [] },
    video_timestamp_seconds: 5,
    detectedDaysAgo: 3,
    actioned: false,
    status: 'new',
    claimable: true,
    estimatedCost: 500,
    ...over,
  };
}

describe('claimDaysLeft', () => {
  it('counts down from the 14-day window', () => {
    expect(claimDaysLeft(f({ detectedDaysAgo: 9 }))).toBe(5);
    expect(claimDaysLeft(f({ detectedDaysAgo: 14 }))).toBe(0);
  });
  it('is null when the window closed, the finding is not claimable, or it was already actioned', () => {
    expect(claimDaysLeft(f({ detectedDaysAgo: 15 }))).toBeNull();
    expect(claimDaysLeft(f({ claimable: false }))).toBeNull();
    expect(claimDaysLeft(f({ status: 'claimed' }))).toBeNull();
  });
});

describe('findingScore', () => {
  it('ranks a closing claim window above the same finding found today', () => {
    const closing = findingScore(f({ detectedDaysAgo: 13 }), 1, undefined).total;
    const fresh = findingScore(f({ detectedDaysAgo: 3 }), 1, undefined).total;
    expect(closing).toBeGreaterThan(fresh);
  });
  it('caps the money part', () => {
    expect(findingScore(f({ estimatedCost: 99_999 }), 1, undefined).parts.money).toBe(TRIAGE.moneyCap);
  });
  it('discounts pre-existing damage', () => {
    const neu = findingScore(f({ comparison: 'new' }), 1, undefined).total;
    const old = findingScore(f({ comparison: 'pre_existing', claimable: false }), 1, undefined).total;
    expect(old).toBeLessThan(neu);
  });
  it('adds repeat and account-context points', () => {
    const base = findingScore(f({}), 1, undefined).total;
    expect(findingScore(f({}), 3, undefined).total).toBeGreaterThan(base);
    expect(findingScore(f({}), 1, { atRisk: true, renewalSoon: true }).total).toBeCloseTo(base + TRIAGE.atRiskPoints + TRIAGE.renewalPoints, 6);
  });
});

describe('triageGroups on the seeded data', () => {
  const ds = seeded();
  it('is sorted by priority, descending, and deterministic', () => {
    const a = triageGroups(ds);
    const b = triageGroups(ds);
    expect(a.map((g) => g.id)).toEqual(b.map((g) => g.id));
    for (let i = 1; i < a.length; i++) expect(a[i - 1]!.priority).toBeGreaterThanOrEqual(a[i]!.priority);
  });
  it("Today's 10 is at most 10 and cuts the open pile down", () => {
    const top = todaysTen(ds);
    expect(top.length).toBeLessThanOrEqual(10);
    expect(openFindingCount(ds)).toBeGreaterThan(top.length);
  });
  it('only contains open findings, each in exactly one group', () => {
    const groups = triageGroups(ds);
    const seen = new Set<string>();
    for (const g of groups) for (const id of g.findingIds) {
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      expect(ds.findings.find((x) => x.id === id)?.status).toBe('new');
    }
  });
  it('breakdown parts add up to the priority', () => {
    for (const g of todaysTen(ds)) {
      const sum = Object.values(g.breakdown).reduce((s, n) => s + n, 0);
      expect(Math.abs(sum - g.priority)).toBeLessThan(0.06);
    }
  });
  it('scopes to one account', () => {
    expect(todaysTen(ds, 'lakeside').every((g) => g.accountId === 'lakeside')).toBe(true);
  });
  it('actioning a group removes it from the queue and the next one moves up', () => {
    const before = todaysTen(ds, 'lakeside');
    const next = actOnFindings(ds, before[0]!.findingIds, 'accepted');
    const after = todaysTen(next, 'lakeside');
    expect(after.some((g) => g.id === before[0]!.id)).toBe(false);
    expect(after[0]!.id).toBe(before[1]!.id);
    expect(openFindingCount(next, 'lakeside')).toBe(openFindingCount(ds, 'lakeside') - before[0]!.findingIds.length);
  });
  it('the template line states the facts it is built from', () => {
    const g = todaysTen(ds)[0]!;
    expect(g.why).toContain(g.propertyName);
    expect(g.why).toContain(String(Math.round(g.estimatedCost)).slice(0, 1));
  });
});
