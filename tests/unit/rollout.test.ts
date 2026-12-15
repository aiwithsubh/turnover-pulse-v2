import { describe, expect, it } from 'vitest';
import { claimSummary } from '../../src/lib/claim';
import type { LLMProvider } from '../../src/lib/llm/core';
import { orchestrate, OrchestratorError } from '../../src/lib/orchestrator';
import { isClosing, isCritical, isMissed, matchRecipes, RECIPES } from '../../src/lib/recipes';
import { ROLLOUT, rolloutAll, rolloutStatus, STAGES } from '../../src/lib/rollout';
import { seeded } from './fixtures';

const ds = seeded();
const by = (id: string) => rolloutStatus(ds, ds.accounts.find((a) => a.id === id)!);

describe('rollout stages', () => {
  it('Gulf is stuck at baselines: 12 of 85 homes, stalled, with a concrete next action', () => {
    const g = by('gulf');
    expect(g.computed).toBe('baseline');
    expect(g.stalled).toBe(true);
    expect(g.criteria.find((c) => c.stage === 'baseline')!.detail).toContain('12 of 85');
    expect(g.nextAction).toContain('65 more homes');
    expect(g.day14.go).toBe(false);
  });
  it('Desert is declared pilot but the data supports full rollout', () => {
    const d = by('desert');
    expect(d.declared).toBe('pilot');
    expect(d.computed).toBe('expand');
    expect(d.mismatch).toBe('ready');
    expect(d.day14.go).toBe(true);
  });
  it('Lakeside is declared full rollout but its at-risk health holds it at review', () => {
    const l = by('lakeside');
    expect(l.computed).toBe('review');
    expect(l.mismatch).toBe('ahead');
    expect(l.nextAction).toContain('at-risk');
    expect(l.day14.go).toBe(false);
  });
  it('long-connected accounts are live, not stalled', () => {
    for (const id of ['summit', 'pine', 'redwood', 'lakeside']) {
      const s = by(id);
      expect(s.inRollout).toBe(false);
      expect(s.stalled).toBe(false);
    }
  });
  it('computed stage is the first unmet criterion, in order', () => {
    for (const s of rolloutAll(ds)) {
      const firstUnmet = s.criteria.find((c) => !c.met);
      expect(s.computed).toBe(firstUnmet ? firstUnmet.stage : 'expand');
      expect(STAGES).toContain(s.computed);
    }
  });
  it('rolling-out accounts sort first, stalled first among them', () => {
    const order = rolloutAll(ds);
    expect(order[0]!.accountId).toBe('gulf');
    const firstLive = order.findIndex((s) => !s.inRollout);
    expect(order.slice(firstLive).every((s) => !s.inRollout)).toBe(true);
  });
  it('hours saved states its assumption and equals inspections x minutes / 60', () => {
    const d = by('desert');
    expect(d.day14.hoursSaved).toBeCloseTo(Math.round(((d.day14.inspections * ROLLOUT.minutesPerInspection) / 60) * 10) / 10, 5);
  });
});

describe('recipe conditions', () => {
  it('finding_critical only matches new, unactioned MAJOR damage', () => {
    const f = ds.findings.find(isCritical)!;
    expect(f.severity).toBe('MAJOR');
    expect(f.status).toBe('new');
    expect(ds.findings.filter(isCritical).every((x) => x.category === 'damage' && x.comparison === 'new')).toBe(true);
  });
  it('step_missed needs the threshold within 7 days; claim_closing needs 3 days or fewer', () => {
    for (const i of ds.inspections.filter(isMissed)) {
      expect(i.dayAgo).toBeLessThan(7);
      expect(i.checklistCounts.missed).toBeGreaterThanOrEqual(3);
    }
    expect(ds.findings.filter(isClosing).length).toBeGreaterThan(0);
  });
  it('matches are per account, deduplicated by cleaner, and name real subjects', () => {
    for (const a of ds.accounts) {
      const m = matchRecipes(ds, a.id);
      expect(m.every((x) => x.accountId === a.id)).toBe(true);
      const cleaners = m.filter((x) => x.recipeId === 'step_missed').map((x) => ds.inspections.find((i) => i.id === x.subjectId)!.cleanerId);
      expect(new Set(cleaners).size).toBe(cleaners.length);
    }
  });
  it('the three recipes are defined', () => {
    expect(RECIPES.map((r) => r.id)).toEqual(['finding_critical', 'step_missed', 'claim_closing']);
  });
});

describe('recipes through the orchestrator', () => {
  const none = { providers: [] as LLMProvider[] };
  const first = (id: 'finding_critical' | 'step_missed' | 'claim_closing') => matchRecipes(ds, 'summit').find((m) => m.recipeId === id)!;

  it('finding_critical: a PMS dry run, an owner draft and a claim packet, all needing approval', async () => {
    const m = first('finding_critical');
    const out = await orchestrate(ds, { type: 'recipe', recipeId: m.recipeId, accountId: m.accountId, subjectId: m.subjectId }, none);
    expect(out.requiresApproval).toBe(true);
    expect(out.actions.map((a) => a.kind)).toEqual(['pms_task', 'owner_note', 'claim_packet']);
    const pms = out.actions[0]!;
    expect(pms.status).toBe('dry_run');
    expect(JSON.parse(pms.body).dry_run).toBe(true);
    expect(out.actions.slice(1).every((a) => a.status === 'draft')).toBe(true);
    const f = ds.findings.find((x) => x.id === m.subjectId)!;
    expect(out.actions[2]!.body).toBe(claimSummary(ds, f));
    expect(out.trace.steps.map((s) => s.name)).toEqual(['recipe_match', 'pms_create_task_dry_run', 'owner_note', 'claim_packet']);
  });

  it('claim_closing: a claim packet and an ops-lead email that names the days left', async () => {
    const m = first('claim_closing');
    const out = await orchestrate(ds, { type: 'recipe', recipeId: m.recipeId, accountId: m.accountId, subjectId: m.subjectId }, none);
    expect(out.actions.map((a) => a.kind)).toEqual(['claim_packet', 'ops_email']);
    expect(out.actions[1]!.body).toMatch(/closes in \d days?/);
  });

  it('step_missed: the cleaner message comes from the Coaching Agent, so its guardrails apply', async () => {
    const m = first('step_missed');
    const out = await orchestrate(ds, { type: 'recipe', recipeId: m.recipeId, accountId: m.accountId, subjectId: m.subjectId }, none);
    expect(out.actions).toHaveLength(1);
    expect(out.actions[0]!.kind).toBe('cleaner_note');
    expect(out.actions[0]!.source).toBe('template');
    expect(out.actions[0]!.body).not.toMatch(/fired|deduct/i);
  });

  it('re-checks the condition: a subject that does not match is refused', async () => {
    const quiet = ds.findings.find((f) => f.accountId === 'summit' && !isCritical(f))!;
    await expect(orchestrate(ds, { type: 'recipe', recipeId: 'finding_critical', accountId: 'summit', subjectId: quiet.id }, none)).rejects.toMatchObject({ code: 'recipe_condition_not_met' });
  });
  it('refuses a subject from another account, an unknown recipe and an unknown account', async () => {
    const m = first('finding_critical');
    await expect(orchestrate(ds, { type: 'recipe', recipeId: m.recipeId, accountId: 'lakeside', subjectId: m.subjectId }, none)).rejects.toBeInstanceOf(OrchestratorError);
    await expect(orchestrate(ds, { type: 'recipe', recipeId: 'nope' as never, accountId: 'summit', subjectId: m.subjectId }, none)).rejects.toMatchObject({ code: 'unknown_recipe' });
    await expect(orchestrate(ds, { type: 'recipe', recipeId: m.recipeId, accountId: 'zzz', subjectId: m.subjectId }, none)).rejects.toMatchObject({ code: 'unknown_account' });
  });
  it('create_task is only ever called as a dry run', async () => {
    const m = first('finding_critical');
    const out = await orchestrate(ds, { type: 'recipe', recipeId: m.recipeId, accountId: m.accountId, subjectId: m.subjectId }, none);
    expect(out.actions[0]!.body).toContain('"dry_run": true');
  });
});
