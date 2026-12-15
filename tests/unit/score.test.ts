import { describe, expect, it } from 'vitest';
import { healthScore, safeRatio, scoreSparkline, statusFor, WEIGHTS } from '../../src/lib/score';
import type { Inspection, Turnover } from '../../src/lib/types';
import { seeded, tinyDataset } from './fixtures';

function allFinite(h: ReturnType<typeof healthScore>): boolean {
  const nums = [h.score, ...h.parts.flatMap((p) => [p.value, p.points]), ...Object.values(h.current), ...Object.values(h.prior)];
  return nums.every((n) => Number.isFinite(n));
}

function turnover(id: string, dayAgo: number): Turnover {
  return { id, accountId: 'acc', propertyId: 'p1', reservationId: `${id}-r`, cleanerId: 'c1', dayAgo, taskType: 'Standard turnover' };
}

function inspection(id: string, dayAgo: number, status: Inspection['status'] = 'completed'): Inspection {
  return {
    id,
    accountId: 'acc',
    propertyId: 'p1',
    turnoverId: `${id}-t`,
    cleanerId: 'c1',
    dayAgo,
    createdAt: 0,
    status,
    checklistCounts: { verified: 8, missed: 0, explained: 0, not_checked: 0, pending: 0 },
    hasReport: status === 'completed',
    findingIds: [],
  };
}

describe('health score', () => {
  it('weights sum to 100', () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it('scores the seeded accounts in the intended bands', () => {
    const ds = seeded();
    const s = Object.fromEntries(ds.accounts.map((a) => [a.id, healthScore(ds, a.id)]));
    expect(s.lakeside?.status).toBe('at_risk');
    expect(s.gulf?.status).toBe('watch');
    expect(s.redwood?.status).toBe('healthy');
    expect(s.desert?.status).toBe('healthy');
    expect(s.summit?.status).toBe('healthy');
    expect(s.pine?.status).toBe('healthy');
    for (const h of Object.values(s)) {
      expect(allFinite(h)).toBe(true);
      expect(h.score).toBeGreaterThanOrEqual(0);
      expect(h.score).toBeLessThanOrEqual(100);
    }
    // Parts add up to the score.
    const lk = s.lakeside;
    if (!lk) throw new Error('missing');
    expect(lk.parts.reduce((a, p) => a + p.points, 0)).toBeCloseTo(lk.score, 6);
  });

  it('handles an account with zero inspections (no NaN / Infinity)', () => {
    const ds = tinyDataset({ turnovers: [turnover('t1', 1), turnover('t2', 2)] });
    const h = healthScore(ds, 'acc');
    expect(allFinite(h)).toBe(true);
    expect(h.current.coverage).toBe(0);
    expect(h.current.recording).toBe(0);
    expect(h.status).toBe('at_risk');
  });

  it('handles an account with no data at all', () => {
    const h = healthScore(tinyDataset(), 'acc');
    expect(allFinite(h)).toBe(true);
  });

  it('handles an account with no findings (FAR = 100%, no dismissals, finite)', () => {
    const ds = tinyDataset({
      turnovers: [turnover('i1-t', 1), turnover('i2-t', 2)],
      inspections: [inspection('i1', 1), inspection('i2', 2)],
    });
    const h = healthScore(ds, 'acc');
    expect(allFinite(h)).toBe(true);
    expect(h.current.findings).toBe(0);
    expect(h.current.far).toBe(1);
    expect(h.current.falsePositiveRate).toBe(0);
    expect(h.current.coverage).toBe(1);
    // No prior data -> no trend, and a perfect month scores 100.
    expect(h.trend).toBeNull();
    expect(h.score).toBeCloseTo(100, 6);
  });

  it('an unknown account scores finitely', () => {
    expect(allFinite(healthScore(seeded(), 'nope'))).toBe(true);
  });

  it('safeRatio guards zero and invalid denominators', () => {
    expect(safeRatio(1, 0, 0.5)).toBe(0.5);
    expect(safeRatio(Number.NaN, 2, 0)).toBe(0);
    expect(safeRatio(3, 2, 0)).toBe(1);
    expect(safeRatio(1, 4, 0)).toBe(0.25);
  });

  it('status bands: 80+ healthy, 60-79 watch, <60 at risk', () => {
    expect(statusFor(80)).toBe('healthy');
    expect(statusFor(79.4)).toBe('watch');
    expect(statusFor(60)).toBe('watch');
    expect(statusFor(59.4)).toBe('at_risk');
  });

  it('sparkline has 14 points and gaps before an account connected', () => {
    const ds = seeded();
    const lk = scoreSparkline(ds, 'lakeside');
    expect(lk).toHaveLength(14);
    expect(lk.every((v) => v !== null && Number.isFinite(v))).toBe(true);
    const gulf = scoreSparkline(ds, 'gulf');
    expect(gulf[0]).toBeNull();
    expect(gulf[13]).not.toBeNull();
  });
});
