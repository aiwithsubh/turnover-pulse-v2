/** The damage-claim packet text, shared by the claim page and the claim recipes. All values come from the finding and its inspection. */
import { formatSeconds } from './alerts';
import { CLAIM_WINDOW_DAYS, shortDate } from './analytics';
import { DAY_MS } from './generator';
import type { Dataset, Finding } from './types';

export interface ClaimFacts {
  home: string;
  accountName: string;
  stay: string;
  day: number;
  daysLeft: number;
  expired: boolean;
  deadline: string;
  inspectionId: string;
}

export function claimFacts(ds: Dataset, f: Finding): ClaimFacts {
  const account = ds.accounts.find((a) => a.id === f.accountId);
  const prop = ds.properties.find((p) => p.id === f.propertyId);
  const insp = ds.inspections.find((i) => i.id === f.inspectionId);
  const turnover = insp ? ds.turnovers.find((t) => t.id === insp.turnoverId) : undefined;
  const res = turnover ? ds.reservations.find((r) => r.id === turnover.reservationId) : undefined;
  const day = f.detectedDaysAgo;
  const daysLeft = Math.max(0, CLAIM_WINDOW_DAYS - day);
  return {
    home: prop?.name ?? f.propertyId,
    accountName: account?.name ?? f.accountId,
    stay: res ? `${res.guest}, ${shortDate(ds.now, res.checkInDaysAgo)} to ${shortDate(ds.now, res.checkOutDaysAgo)}` : 'Not linked',
    day,
    daysLeft,
    expired: day > CLAIM_WINDOW_DAYS,
    deadline: new Date(ds.now + daysLeft * DAY_MS).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    inspectionId: insp?.id ?? 'n/a',
  };
}

export function claimSummary(ds: Dataset, f: Finding): string {
  const c = claimFacts(ds, f);
  return [
    'DAMAGE CLAIM SUMMARY (synthetic demo data)',
    `Property: ${c.home} (${c.accountName})`,
    `Guest stay: ${c.stay}`,
    `Finding: ${f.description} (${f.room})`,
    `Severity: ${f.severity} · ${f.category} · ${f.comparison === 'new' ? 'new (not present at baseline)' : f.comparison}`,
    `Detected: ${shortDate(ds.now, c.day)} (day ${c.day} of ${CLAIM_WINDOW_DAYS})`,
    c.expired ? 'Claim window: closed' : `File by: ${c.deadline} (${c.daysLeft} days left)`,
    `Evidence: video at ${formatSeconds(f.video_timestamp_seconds)}; before and after photos attached`,
    `Estimated cost: $${f.estimatedCost.toLocaleString('en-US')}`,
    `Inspection ID: ${c.inspectionId}`,
    `Finding ID: ${f.id}`,
  ].join('\n');
}
