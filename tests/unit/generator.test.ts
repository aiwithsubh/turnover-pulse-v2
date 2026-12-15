import { describe, expect, it } from 'vitest';
import { coverageBetween, homeFailures } from '../../src/lib/analytics';
import { generateDataset, LAKESIDE_PATTERN_CLEANERS, LAKESIDE_PATTERN_HOMES } from '../../src/lib/generator';
import { FIXED_NOW, seeded } from './fixtures';

describe('seeded generator', () => {
  it('same seed gives the same output', () => {
    expect(JSON.stringify(generateDataset(42, FIXED_NOW))).toBe(JSON.stringify(generateDataset(42, FIXED_NOW)));
  });

  it('a different seed gives different output', () => {
    expect(JSON.stringify(generateDataset(1, FIXED_NOW))).not.toBe(JSON.stringify(generateDataset(2, FIXED_NOW)));
  });

  it('only timestamps move with "now": the same records every day', () => {
    const a = generateDataset(7, FIXED_NOW);
    const b = generateDataset(7, FIXED_NOW + 3 * 86_400_000);
    const strip = (d: typeof a) => JSON.stringify({ ...d, now: 0, inspections: d.inspections.map((i) => ({ ...i, createdAt: 0 })) });
    expect(strip(a)).toBe(strip(b));
  });

  it('has the 6 accounts with the specified shape', () => {
    const ds = seeded();
    const brief = ds.accounts.map((a) => [a.name, a.homeCount, a.pms, a.tier]);
    expect(brief).toEqual([
      ['Lakeside Stays', 140, 'Guesty', 'Operations'],
      ['Summit Vacation Co', 310, 'Breezeway', 'Operations'],
      ['Gulf Shore Rentals', 85, 'Hostaway', 'Photos'],
      ['Pine & Harbor', 60, 'Hospitable', 'Photos'],
      ['Redwood Ridge Rentals', 120, 'OwnerRez', 'Operations'],
      ['Desert Sky Stays', 45, 'Boom', 'Photos'],
    ]);
    for (const a of ds.accounts) expect(ds.properties.filter((p) => p.accountId === a.id)).toHaveLength(a.homeCount);
    expect(new Set(ds.properties.map((p) => `${p.accountId}/${p.name}`)).size).toBe(ds.properties.length);
  });

  it('Lakeside: 3 homes fail "too short" > 25%, all recorded by the same 2 cleaners', () => {
    const ds = seeded();
    const rows = homeFailures(ds, 'lakeside', 30).filter((r) => LAKESIDE_PATTERN_HOMES.includes(r.name));
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.tooShortRate).toBeGreaterThan(0.25);
      for (const c of r.cleaners) expect(LAKESIDE_PATTERN_CLEANERS).toContain(c);
    }
  });

  it('Lakeside: coverage dropped from ~92% to below 70% in the last 10 days', () => {
    const ds = seeded();
    expect(coverageBetween(ds, 'lakeside', 10, 29).coverage).toBeGreaterThan(0.9);
    expect(coverageBetween(ds, 'lakeside', 0, 9).coverage).toBeLessThan(0.7);
  });

  it('Summit: one MAJOR / damage / new finding, 9 days old, not actioned', () => {
    const f = seeded().findings.filter((x) => x.accountId === 'summit' && x.severity === 'MAJOR' && x.category === 'damage' && x.comparison === 'new' && !x.actioned);
    expect(f).toHaveLength(1);
    expect(f[0]?.detectedDaysAgo).toBe(9);
  });

  it('Gulf: connected 6 days ago, 12 of 85 homes baselined, no inspections before connecting', () => {
    const ds = seeded();
    expect(ds.accounts.find((a) => a.id === 'gulf')?.connectedDaysAgo).toBe(6);
    expect(ds.properties.filter((p) => p.accountId === 'gulf' && p.baselineCount > 0)).toHaveLength(12);
    expect(ds.inspections.filter((i) => i.accountId === 'gulf' && i.dayAgo >= 6)).toHaveLength(0);
  });

  it('cleaners are a mix of English and Spanish speakers; baselines stay within 0..4', () => {
    const ds = seeded();
    const langs = new Set(ds.cleaners.map((c) => c.language));
    expect(langs).toEqual(new Set(['en', 'es']));
    expect(ds.properties.every((p) => p.baselineCount >= 0 && p.baselineCount <= 4)).toBe(true);
  });

  it('evidence uses no external URLs', () => {
    const ds = seeded();
    for (const f of ds.findings) {
      for (const e of [...f.evidence.before, ...f.evidence.after]) expect(e.url.startsWith('synthetic://')).toBe(true);
    }
  });
});
