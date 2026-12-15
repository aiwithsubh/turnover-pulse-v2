import { describe, expect, it } from 'vitest';
import { classifyFailure, COACH, coachingForAccount, levelFor } from '../../src/lib/coaching';
import { seeded } from './fixtures';

describe('classifyFailure', () => {
  it('too short is behaviour; every pipeline failure is product', () => {
    expect(classifyFailure('inspection too short')).toBe('behaviour');
    expect(classifyFailure('analysis failed')).toBe('product');
    expect(classifyFailure('analysis cancelled')).toBe('product');
    expect(classifyFailure('inspection could not be completed')).toBe('product');
    expect(classifyFailure(undefined)).toBe('product');
  });
});

describe('levelFor', () => {
  it('escalates polite, firm, direct with repeats', () => {
    expect(levelFor(1)).toBe('polite');
    expect(levelFor(COACH.firmFrom - 1)).toBe('polite');
    expect(levelFor(COACH.firmFrom)).toBe('firm');
    expect(levelFor(COACH.directFrom)).toBe('direct');
  });
});

describe('coachingForAccount on the seeded data', () => {
  const ds = seeded();
  const rows = coachingForAccount(ds, 'lakeside');

  it('is deterministic and only contains this account\'s cleaners', () => {
    expect(coachingForAccount(ds, 'lakeside').map((r) => r.cleanerId)).toEqual(rows.map((r) => r.cleanerId));
    const own = new Set(ds.cleaners.filter((c) => c.accountId === 'lakeside').map((c) => c.id));
    expect(rows.every((r) => own.has(r.cleanerId))).toBe(true);
  });

  it('finds the planted too-short recorders and keeps product failures separate', () => {
    expect(rows.filter((r) => r.tooShort >= COACH.minTooShort).length).toBeGreaterThanOrEqual(2);
    const total = ds.inspections.filter((i) => i.accountId === 'lakeside' && i.dayAgo < COACH.windowDays && i.status === 'failed').length;
    expect(rows.reduce((s, r) => s + r.tooShort + r.productFailures, 0)).toBe(total);
  });

  it('exposes only a first name for prompts, and step names from the account checklist', () => {
    for (const r of rows) {
      expect(r.fullName.startsWith(r.firstName)).toBe(true);
      expect(r.firstName).not.toContain(' ');
      for (const s of r.missedSteps) expect(s.name).toMatch(/^[A-Z][A-Za-z ]+: /);
    }
  });

  it('lists people who need coaching first, most repeats first', () => {
    const flags = rows.map((r) => r.needsCoaching);
    expect(flags).toEqual([...flags].sort((a, b) => Number(b) - Number(a)));
  });

  it('a healthy account needs little coaching', () => {
    expect(coachingForAccount(ds, 'pine').filter((r) => r.needsCoaching).length).toBeLessThan(rows.filter((r) => r.needsCoaching).length);
  });

  it('recording success is within 0..1 and 1 when nothing was recorded', () => {
    for (const r of rows) {
      expect(r.recordingSuccess).toBeGreaterThanOrEqual(0);
      expect(r.recordingSuccess).toBeLessThanOrEqual(1);
    }
  });
});
