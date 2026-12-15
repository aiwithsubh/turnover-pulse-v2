/**
 * Rollout Tracker. Plain code. Each stage has an exit criterion measured from the account's data; the computed stage is the first
 * stage whose exit is not met. The tracker compares it with the stage someone declared, flags stalled accounts, and names the next action.
 *
 * Stages: connect -> baseline -> checklist -> pilot -> review -> expand.
 * Proxies, stated plainly: "checklist approved" is measured as "checklist steps are being verified in inspections", because the
 * prototype has no approval record. "Baseline coverage" is homes with at least one baseline, not rooms.
 */
import { CLAIM_WINDOW_DAYS, baselineCoverage } from './analytics';
import { healthScore, indexOf, windowMetrics } from './score';
import type { Account, Dataset, RolloutStage } from './types';

export const STAGES: RolloutStage[] = ['connect', 'baseline', 'checklist', 'pilot', 'review', 'expand'];

export const STAGE_LABEL: Record<RolloutStage, string> = {
  connect: 'Homes synced',
  baseline: 'Baselines',
  checklist: 'Checklist',
  pilot: 'Pilot',
  review: 'Day-14 review',
  expand: 'Full rollout',
};

export const ROLLOUT = {
  baselineTarget: 0.9,
  pilotCoverage: 0.8,
  reviewDay: 14,
  /** Days since connecting by which each stage should be done. Past this with the exit unmet means stalled. */
  targetDays: { connect: 2, baseline: 5, checklist: 10, pilot: 21, review: 28, expand: 42 } as Record<RolloutStage, number>,
  /** An account connected longer ago than this is live, not rolling out. */
  rolloutWindowDays: 60,
  /** Assumption for the Day-14 summary, not a measurement: minutes a person would spend watching one walkthrough. */
  minutesPerInspection: 15,
} as const;

export interface Criterion {
  stage: RolloutStage;
  label: string;
  met: boolean;
  /** What was measured, in words, for the UI. */
  detail: string;
}

export interface Day14Summary {
  /** Estimated cost of findings detected in the last 14 days. */
  dollarsCaught: number;
  claimable: number;
  inspections: number;
  /** Hours a person would have spent, ASSUMING `minutesPerInspection` each. */
  hoursSaved: number;
  go: boolean;
  reason: string;
}

export interface RolloutStatus {
  accountId: string;
  accountName: string;
  declared: RolloutStage;
  /** First stage whose exit criterion is unmet, or `expand` when all five are met. */
  computed: RolloutStage;
  criteria: Criterion[];
  completed: number;
  daysConnected: number;
  inRollout: boolean;
  stalled: boolean;
  /** `ahead`: declared stage is further than the data supports. `ready`: data supports a later stage than declared. */
  mismatch: 'ahead' | 'ready' | null;
  nextAction: string;
  day14: Day14Summary;
}

function pctInt(n: number): number {
  return Math.round(n * 100);
}

export function rolloutStatus(ds: Dataset, account: Account): RolloutStatus {
  const idx = indexOf(ds);
  const base = baselineCoverage(ds, account.id);
  const m = windowMetrics(ds, account.id, 0, 29);
  const health = healthScore(ds, account.id);
  const findings = idx.findingsByAccount.get(account.id) ?? [];
  const catches = findings.filter((f) => f.claimable).length;
  const baselineShare = base.homes > 0 ? base.baselined / base.homes : 0;
  const synced = base.homes >= account.homeCount;
  const verifying = m.verified + m.missed > 0;
  const days = account.connectedDaysAgo;

  const criteria: Criterion[] = [
    { stage: 'connect', label: STAGE_LABEL.connect, met: synced, detail: `${base.homes} of ${account.homeCount} homes synced` },
    { stage: 'baseline', label: STAGE_LABEL.baseline, met: baselineShare >= ROLLOUT.baselineTarget, detail: `${base.baselined} of ${base.homes} homes baselined (${pctInt(baselineShare)}%, need ${pctInt(ROLLOUT.baselineTarget)}%)` },
    { stage: 'checklist', label: STAGE_LABEL.checklist, met: verifying, detail: verifying ? `${m.verified + m.missed} checklist steps measured in the last 30 days` : 'no checklist steps measured yet' },
    {
      stage: 'pilot',
      label: STAGE_LABEL.pilot,
      met: m.coverage >= ROLLOUT.pilotCoverage && catches > 0,
      detail: `coverage ${pctInt(m.coverage)}% (need ${pctInt(ROLLOUT.pilotCoverage)}%), ${catches} claimable ${catches === 1 ? 'catch' : 'catches'}`,
    },
    {
      stage: 'review',
      label: STAGE_LABEL.review,
      met: days >= ROLLOUT.reviewDay && health.status !== 'at_risk',
      detail: days < ROLLOUT.reviewDay ? `day ${days} of ${ROLLOUT.reviewDay}, review not due yet` : `day ${days}, health ${health.score.toFixed(0)} (${health.status.replace('_', ' ')})`,
    },
  ];
  const firstUnmet = criteria.find((c) => !c.met);
  const computed: RolloutStage = firstUnmet ? firstUnmet.stage : 'expand';
  const completed = criteria.filter((c) => c.met).length;

  const recent = findings.filter((f) => f.detectedDaysAgo <= ROLLOUT.reviewDay);
  const inspections = (idx.inspectionsByAccount.get(account.id) ?? []).filter((i) => i.dayAgo <= ROLLOUT.reviewDay).length;
  const go = !firstUnmet || firstUnmet.stage === 'review' ? health.status !== 'at_risk' && completed >= 4 : false;
  const day14: Day14Summary = {
    dollarsCaught: recent.reduce((s, f) => s + f.estimatedCost, 0),
    claimable: recent.filter((f) => f.claimable).length,
    inspections,
    hoursSaved: Math.round(((inspections * ROLLOUT.minutesPerInspection) / 60) * 10) / 10,
    go,
    reason: go ? 'Exit criteria met and health is not at risk.' : firstUnmet ? `${STAGE_LABEL[firstUnmet.stage]} is not complete: ${firstUnmet.detail}.` : 'Review not complete.',
  };

  const stageIdx = (s: RolloutStage) => STAGES.indexOf(s);
  const inRollout = days <= ROLLOUT.rolloutWindowDays;
  const stalled = inRollout && computed !== 'expand' && days > ROLLOUT.targetDays[computed];
  const mismatch = stageIdx(account.rolloutStage) > stageIdx(computed) ? 'ahead' : stageIdx(account.rolloutStage) < stageIdx(computed) ? 'ready' : null;

  return {
    accountId: account.id,
    accountName: account.name,
    declared: account.rolloutStage,
    computed,
    criteria,
    completed,
    daysConnected: days,
    inRollout,
    stalled,
    mismatch,
    nextAction: nextAction(computed, { base, baselineShare, m, catches, health, days, account }),
    day14,
  };
}

function nextAction(
  stage: RolloutStage,
  x: { base: { baselined: number; homes: number }; baselineShare: number; m: { coverage: number }; catches: number; health: { score: number; status: string }; days: number; account: Account },
): string {
  switch (stage) {
    case 'connect':
      return `Sync the remaining ${Math.max(0, x.account.homeCount - x.base.homes)} homes from ${x.account.pms}.`;
    case 'baseline': {
      const need = Math.max(0, Math.ceil(x.base.homes * ROLLOUT.baselineTarget) - x.base.baselined);
      return `Record baselines for ${need} more homes to reach ${pctInt(ROLLOUT.baselineTarget)}%. Ask ${x.account.opsLead.name} for access windows.`;
    }
    case 'checklist':
      return `Get ${x.account.opsLead.name} to approve the checklist so steps can be verified.`;
    case 'pilot':
      return x.m.coverage < ROLLOUT.pilotCoverage
        ? `Raise coverage from ${pctInt(x.m.coverage)}% to ${pctInt(ROLLOUT.pilotCoverage)}%: check which task type is missing the recording link.`
        : 'Keep the pilot running until the first claimable catch.';
    case 'review':
      return x.days < ROLLOUT.reviewDay
        ? `Hold the Day-14 go/no-go review on day ${ROLLOUT.reviewDay}.`
        : x.health.status === 'at_risk'
          ? `Resolve the at-risk health score (${x.health.score.toFixed(0)}) before the go/no-go call. Start with the triage queue.`
          : 'Hold the Day-14 go/no-go review.';
    case 'expand':
      return 'Plan the next wave of homes and agree the renewal date.';
  }
}

/** All accounts, rolling-out accounts first, stalled first within those. */
export function rolloutAll(ds: Dataset): RolloutStatus[] {
  return ds.accounts
    .map((a) => rolloutStatus(ds, a))
    .sort((a, b) => Number(b.inRollout) - Number(a.inRollout) || Number(b.stalled) - Number(a.stalled) || a.daysConnected - b.daysConnected);
}

export { CLAIM_WINDOW_DAYS };
