import type { Dataset, DismissReason, Finding, FindingStatus } from './types';
import { clamp01, indexOf, safeRatio } from './score';

/**
 * Findings Actioned Rate (FAR), the number this tool is built to move:
 *
 *   FAR = findings accepted, turned into a task or claim, or dismissed with a reason
 *         ÷ findings delivered
 *
 * A finding counts as actioned as soon as a person has done something with it, whatever they decided.
 * Only a finding still sitting in `new` is un-actioned.
 */
export function isActioned(f: Pick<Finding, 'status'>): boolean {
  return f.status !== 'new';
}

/** A dismissal is a person telling us the finding was wrong or irrelevant. It is the false-positive signal. */
export function isDismissed(f: Pick<Finding, 'status'>): boolean {
  return f.status === 'dismissed';
}

export interface FarResult {
  delivered: number;
  actioned: number;
  dismissed: number;
  /** actioned ÷ delivered. With nothing delivered there is nothing left un-actioned, so it is 1. */
  far: number;
  /** dismissed ÷ delivered. With nothing delivered it is 0. */
  falsePositiveRate: number;
}

export function farOf(findings: readonly Finding[]): FarResult {
  const delivered = findings.length;
  const actioned = findings.filter(isActioned).length;
  const dismissed = findings.filter(isDismissed).length;
  return {
    delivered,
    actioned,
    dismissed,
    far: safeRatio(actioned, delivered, 1),
    falsePositiveRate: safeRatio(dismissed, delivered, 0),
  };
}

/** FAR for findings detected in [fromDay, toDay] days ago (inclusive, 0 = today). */
export function farForAccount(ds: Dataset, accountId: string, fromDay: number, toDay: number): FarResult {
  const rows = (indexOf(ds).findingsByAccount.get(accountId) ?? []).filter((f) => f.detectedDaysAgo >= fromDay && f.detectedDaysAgo <= toDay);
  return farOf(rows);
}

/** Weekly FAR for the last `weeks` weeks, oldest first. Weeks with no findings are `null`, not 100%. */
export function farWeekly(ds: Dataset, accountId: string, weeks = 4): (number | null)[] {
  const out: (number | null)[] = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const r = farForAccount(ds, accountId, w * 7, w * 7 + 6);
    out.push(r.delivered > 0 ? clamp01(r.far) : null);
  }
  return out;
}

/** Record a person's decision on findings. Anything but `new` counts as actioned for FAR. Returns a new dataset. */
export function actOnFindings(ds: Dataset, ids: string[], status: Exclude<FindingStatus, 'new'>, reason?: DismissReason): Dataset {
  const set = new Set(ids);
  return {
    ...ds,
    findings: ds.findings.map((f) =>
      set.has(f.id) ? { ...f, status, actioned: true, dismissReason: status === 'dismissed' ? (reason ?? 'other') : undefined } : f,
    ),
  };
}
