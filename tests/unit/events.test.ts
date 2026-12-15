import { describe, expect, it } from 'vitest';
import { damageDollarsAtRisk, inspectionsLast24h } from '../../src/lib/analytics';
import { applyEvent, buildEvent } from '../../src/lib/events';
import { buildChecklist } from '../../src/lib/generator';
import { healthScore } from '../../src/lib/score';
import { seeded } from './fixtures';

describe('test events', () => {
  it('inspection.failed lowers Lakeside health and counts as a too-short failure', () => {
    const ds = seeded();
    const env = buildEvent(ds, 'lakeside', 'inspection.failed');
    expect(env.data.reason).toBe('inspection too short');
    expect(env.data.report).toBeUndefined();
    const next = applyEvent(ds, JSON.parse(JSON.stringify(env)));
    expect(healthScore(next, 'lakeside').score).toBeLessThan(healthScore(ds, 'lakeside').score);
    expect(next.inspections.length).toBe(ds.inspections.length + 1);
    expect(ds.inspections.length).toBe(seeded().inspections.length); // input not mutated
  });

  it('inspection.completed carries report, checklist, delivery, URLs, completed_at and adds damage $', () => {
    const ds = seeded();
    const env = buildEvent(ds, 'lakeside', 'inspection.completed');
    expect(env.data.report?.findings[0]?.severity).toBe('MODERATE');
    expect(env.data.delivery).toEqual({ sent: true, reason: 'findings' });
    expect(env.data.report_url).toBeTruthy();
    expect(env.data.video_url).toBeTruthy();
    expect(env.data.completed_at).toBeTruthy();
    expect(env.data.checklist?.status).toBe('complete');
    const next = applyEvent(ds, env);
    expect(damageDollarsAtRisk(next)).toBe(damageDollarsAtRisk(ds) + 650);
  });

  it('inspection.recording_completed carries a checklist but no report, and bumps the 24h count', () => {
    const ds = seeded();
    const env = buildEvent(ds, 'summit', 'inspection.recording_completed');
    expect(env.data.report).toBeUndefined();
    expect(env.data.checklist?.status).toBe('in_progress');
    expect(env.data.checklist?.counts.pending).toBeGreaterThan(0);
    expect(inspectionsLast24h(applyEvent(ds, env))).toBe(inspectionsLast24h(ds) + 1);
  });

  it('successive events get distinct inspection ids', () => {
    const ds = seeded();
    const a = buildEvent(ds, 'lakeside', 'inspection.failed');
    const ds2 = applyEvent(ds, a);
    const b = buildEvent(ds2, 'lakeside', 'inspection.failed');
    expect(a.data.id).not.toBe(b.data.id);
  });

  it('checklist items: reason only on explained, image_url + timestamp only on verified', () => {
    const c = buildChecklist({ id: 'x', status: 'completed', checklistCounts: { verified: 3, missed: 2, explained: 2, not_checked: 1, pending: 0 } }, 0);
    expect(c.items).toHaveLength(8);
    for (const it of c.items) {
      expect('reason' in it).toBe(it.state === 'explained');
      expect('image_url' in it).toBe(it.state === 'verified');
    }
    expect(c.items[0]?.name).toBe('Kitchen: counters wiped');
  });
});
