import { describe, expect, it } from 'vitest';
import {
  alertsForAccount,
  claimClockAlerts,
  coverageDropAlert,
  expansionAlert,
  recordingFailureAlert,
  stalledOnboardingAlert,
} from '../../src/lib/alerts';
import type { Dataset, Finding, Inspection } from '../../src/lib/types';
import { seeded } from './fixtures';

const types = (ds: Dataset, id: string) => alertsForAccount(ds, id).map((a) => a.type).sort();

describe('alert rules on the seeded data', () => {
  const ds = seeded();

  it('fires exactly the intended alerts per account', () => {
    expect(types(ds, 'lakeside')).toEqual(['coverage_drop', 'recording_failures']);
    expect(types(ds, 'summit')).toEqual(['claim_clock']);
    expect(types(ds, 'gulf')).toEqual(['stalled_onboarding']);
    expect(types(ds, 'pine')).toEqual(['expansion']);
  });
});

describe('rule 1: recording failures', () => {
  it('fires for the 3 Lakeside homes, naming the 2 cleaners', () => {
    const a = recordingFailureAlert(seeded(), 'lakeside');
    expect(a).not.toBeNull();
    expect(String(a?.facts.homeList).split(', ').sort()).toEqual(['Birch Point 4', 'Heron Bay 11', 'Lakeview Loft 2']);
    expect(a?.recipients.map((r) => r.name).sort()).toEqual(['Jake Turner', 'María González']);
    expect(a?.recipients.map((r) => r.language).sort()).toEqual(['en', 'es']);
  });

  it('stays silent when the failures are not "too short"', () => {
    const ds = seeded();
    const changed: Dataset = {
      ...ds,
      inspections: ds.inspections.map((i) => (i.failureReason === 'inspection too short' ? { ...i, failureReason: 'analysis failed' as const } : i)),
    };
    expect(recordingFailureAlert(changed, 'lakeside')).toBeNull();
  });

  it('stays silent for healthy accounts', () => {
    expect(recordingFailureAlert(seeded(), 'summit')).toBeNull();
  });
});

describe('rule 2: coverage drop', () => {
  it('fires for Lakeside with the new task type as the cause', () => {
    const a = coverageDropAlert(seeded(), 'lakeside');
    expect(a).not.toBeNull();
    expect(Number(a?.facts.coverageNowPct)).toBeLessThan(70);
    expect(Number(a?.facts.coveragePriorPct)).toBeGreaterThanOrEqual(90);
    expect(a?.facts.newTaskType).toBe('Same-day flip');
  });

  it('stays silent once the missing inspections exist', () => {
    const ds = seeded();
    const inspected = new Set(ds.inspections.map((i) => i.turnoverId));
    const extra: Inspection[] = ds.turnovers
      .filter((t) => t.accountId === 'lakeside' && t.dayAgo < 10 && !inspected.has(t.id))
      .map((t) => ({
        id: `fix_${t.id}`,
        accountId: t.accountId,
        propertyId: t.propertyId,
        turnoverId: t.id,
        cleanerId: t.cleanerId,
        dayAgo: t.dayAgo,
        createdAt: 0,
        status: 'completed',
        checklistCounts: { verified: 8, missed: 0, explained: 0, not_checked: 0, pending: 0 },
        hasReport: true,
        findingIds: [],
      }));
    expect(coverageDropAlert({ ...ds, inspections: [...ds.inspections, ...extra] }, 'lakeside')).toBeNull();
  });

  it('does not fire for a brand-new account (that is onboarding, not a drop)', () => {
    expect(coverageDropAlert(seeded(), 'gulf')).toBeNull();
  });
});

describe('rule 3: claim clock', () => {
  it('fires on day 9 of 14 for the Summit finding', () => {
    const list = claimClockAlerts(seeded(), 'summit');
    expect(list).toHaveLength(1);
    expect(list[0]?.facts.dayNumber).toBe(9);
    expect(list[0]?.facts.daysLeft).toBe(5);
    expect(list[0]?.facts.estimatedCost).toBe(1850);
    expect(list[0]?.title).toContain('day 9 of 14');
  });

  const withDay = (day: number, patch: Partial<Finding> = {}): Dataset => {
    const ds = seeded();
    return { ...ds, findings: ds.findings.map((f) => (f.id.endsWith('_claim') ? { ...f, detectedDaysAgo: day, ...patch } : f)) };
  };

  it('stays silent before day 7 and after day 14', () => {
    expect(claimClockAlerts(withDay(6), 'summit')).toHaveLength(0);
    expect(claimClockAlerts(withDay(15), 'summit')).toHaveLength(0);
    expect(claimClockAlerts(withDay(7), 'summit')).toHaveLength(1);
    expect(claimClockAlerts(withDay(14), 'summit')).toHaveLength(1);
  });

  it('stays silent once actioned, or if not MAJOR, or not new', () => {
    expect(claimClockAlerts(withDay(9, { actioned: true }), 'summit')).toHaveLength(0);
    expect(claimClockAlerts(withDay(9, { severity: 'MODERATE' }), 'summit')).toHaveLength(0);
    expect(claimClockAlerts(withDay(9, { comparison: 'pre_existing' }), 'summit')).toHaveLength(0);
  });

  it('ignores the MAJOR finding that was already actioned (Pine)', () => {
    expect(claimClockAlerts(seeded(), 'pine')).toHaveLength(0);
  });
});

describe('rule 4: stalled onboarding', () => {
  it('fires for Gulf Shore (12 of 85, 6 days)', () => {
    const a = stalledOnboardingAlert(seeded(), 'gulf');
    expect(a?.facts.baselinedHomes).toBe(12);
    expect(a?.facts.homes).toBe(85);
    expect(a?.facts.connectedDays).toBe(6);
  });

  it('stays silent within the first 5 days', () => {
    const ds = seeded();
    const fresh = { ...ds, accounts: ds.accounts.map((a) => (a.id === 'gulf' ? { ...a, connectedDaysAgo: 5 } : a)) };
    expect(stalledOnboardingAlert(fresh, 'gulf')).toBeNull();
  });

  it('stays silent once half the homes have a baseline', () => {
    const ds = seeded();
    let n = 0;
    const done = { ...ds, properties: ds.properties.map((p) => (p.accountId === 'gulf' && n++ < 43 ? { ...p, baselineCount: 1 } : p)) };
    expect(stalledOnboardingAlert(done, 'gulf')).toBeNull();
  });
});

describe('rule 5: expansion signal', () => {
  it('fires for Pine & Harbor (Photos tier, heavy checklist use)', () => {
    const a = expansionAlert(seeded(), 'pine');
    expect(a).not.toBeNull();
    expect(Number(a?.facts.checklistPct)).toBeGreaterThanOrEqual(90);
  });

  it('stays silent for Operations-tier accounts', () => {
    expect(expansionAlert(seeded(), 'summit')).toBeNull();
  });

  it('stays silent when checklist completion is below 90%', () => {
    const ds = seeded();
    const low = {
      ...ds,
      inspections: ds.inspections.map((i) =>
        i.accountId === 'pine' ? { ...i, checklistCounts: { ...i.checklistCounts, verified: 4, missed: 4 } } : i,
      ),
    };
    expect(expansionAlert(low, 'pine')).toBeNull();
  });

  it('stays silent for an account still onboarding (Gulf)', () => {
    expect(expansionAlert(seeded(), 'gulf')).toBeNull();
  });
});
