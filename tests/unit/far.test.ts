import { describe, expect, it } from 'vitest';
import { farForAccount, farOf, farWeekly, isActioned, isDismissed } from '../../src/lib/far';
import { falsePositiveValue, FALSE_POSITIVE_CEILING, healthScore } from '../../src/lib/score';
import type { Finding, FindingStatus } from '../../src/lib/types';
import { seeded } from './fixtures';

function finding(status: FindingStatus, day = 0): Finding {
  return {
    id: `f-${status}-${day}-${Math.random()}`,
    inspectionId: 'i',
    accountId: 'acc',
    propertyId: 'p',
    description: 'd',
    room: 'Kitchen',
    severity: 'MINOR',
    category: 'damage',
    comparison: 'new',
    evidence: { before: [], after: [] },
    video_timestamp_seconds: 10,
    detectedDaysAgo: day,
    actioned: status !== 'new',
    status,
    claimable: true,
    estimatedCost: 100,
  };
}

describe('FAR', () => {
  it('counts accepted, task, claim and dismissed as actioned; only `new` is not', () => {
    expect(isActioned(finding('new'))).toBe(false);
    for (const s of ['accepted', 'task_created', 'claimed', 'dismissed'] as const) expect(isActioned(finding(s))).toBe(true);
    expect(isDismissed(finding('dismissed'))).toBe(true);
    expect(isDismissed(finding('claimed'))).toBe(false);
  });

  it('is actioned ÷ delivered', () => {
    const r = farOf([finding('new'), finding('accepted'), finding('task_created'), finding('dismissed')]);
    expect(r).toMatchObject({ delivered: 4, actioned: 3, dismissed: 1, far: 0.75, falsePositiveRate: 0.25 });
  });

  it('with nothing delivered: FAR is 1 (nothing left un-actioned), false positives 0, no NaN', () => {
    const r = farOf([]);
    expect(r).toEqual({ delivered: 0, actioned: 0, dismissed: 0, far: 1, falsePositiveRate: 0 });
  });

  it('seeded: Lakeside has the lowest FAR and Summit the highest of the two', () => {
    const ds = seeded();
    const lk = farForAccount(ds, 'lakeside', 0, 13);
    const sm = farForAccount(ds, 'summit', 0, 13);
    expect(lk.far).toBeLessThan(0.4);
    expect(sm.far).toBeGreaterThan(0.8);
  });

  it('weekly series has 4 points, oldest first, with null for weeks without findings', () => {
    const ds = seeded();
    const w = farWeekly(ds, 'lakeside', 4);
    expect(w).toHaveLength(4);
    for (const v of w) expect(v === null || (v >= 0 && v <= 1)).toBe(true);
    // Gulf Shore connected 6 days ago, so the older weeks have nothing to measure.
    expect(farWeekly(ds, 'gulf', 4).slice(0, 2)).toEqual([null, null]);
  });

  it('seeded findings: status and flags are consistent', () => {
    const ds = seeded();
    for (const f of ds.findings) {
      expect(f.actioned).toBe(f.status !== 'new');
      expect(f.claimable).toBe(f.category === 'damage' && f.comparison === 'new');
      if (f.status === 'dismissed') expect(f.dismissReason).toBeDefined();
      else expect(f.dismissReason).toBeUndefined();
      if (f.status === 'claimed') expect(f.claimable).toBe(true);
    }
  });

  it('is deterministic for a seed', () => {
    const a = seeded().findings.map((f) => `${f.id}:${f.status}:${f.dismissReason ?? ''}`);
    const b = seeded().findings.map((f) => `${f.id}:${f.status}:${f.dismissReason ?? ''}`);
    expect(a).toEqual(b);
  });
});

describe('false-positive signal', () => {
  it('is 1 with no dismissals and 0 at or above the ceiling', () => {
    expect(falsePositiveValue(0)).toBe(1);
    expect(falsePositiveValue(FALSE_POSITIVE_CEILING)).toBe(0);
    expect(falsePositiveValue(0.9)).toBe(0);
    expect(falsePositiveValue(FALSE_POSITIVE_CEILING / 2)).toBeCloseTo(0.5, 10);
  });

  it('health score exposes FAR and the false-positive rate it was computed from', () => {
    const h = healthScore(seeded(), 'summit');
    expect(h.current.far).toBeCloseTo(h.current.actioned / h.current.findings, 10);
    const far = h.parts.find((p) => p.key === 'far');
    expect(far?.weight).toBe(20);
    expect(far?.points).toBeCloseTo(20 * h.current.far, 6);
  });
});
