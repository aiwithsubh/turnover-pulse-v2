import { baselineCoverage, CLAIM_WINDOW_DAYS, coverageBetween, homeFailures, shortDate } from './analytics';
import { DAY_MS, NEW_TASK_TYPE } from './generator';
import { healthScore, indexOf } from './score';
import type { Dataset, Language } from './types';

export type AlertType = 'recording_failures' | 'coverage_drop' | 'claim_clock' | 'stalled_onboarding' | 'expansion';
export type AlertSeverity = 'critical' | 'high' | 'medium' | 'opportunity';

export const SEVERITY_RANK: Record<AlertSeverity, number> = { critical: 0, high: 1, medium: 2, opportunity: 3 };
export const SEVERITY_LABEL: Record<AlertSeverity, string> = { critical: 'Critical', high: 'High', medium: 'Medium', opportunity: 'Opportunity' };

export const ALERT_TYPE_LABEL: Record<AlertType, string> = {
  recording_failures: 'Recording failures',
  coverage_drop: 'Coverage drop',
  claim_clock: 'Claim clock',
  stalled_onboarding: 'Stalled onboarding',
  expansion: 'Expansion signal',
};

/** Rule thresholds, kept in one place so the walkthrough and the tests use the same numbers. */
export const RULES = {
  recording: { windowDays: 30, minFailures: 3, maxTooShortRate: 0.2 },
  coverage: { recentDays: 10, priorFrom: 10, priorTo: 29, threshold: 0.7, priorMin: 0.8 },
  claim: { minDay: 7, maxDay: CLAIM_WINDOW_DAYS },
  onboarding: { minDaysConnected: 5, minBaselineShare: 0.5 },
  expansion: { minChecklist: 0.9, minActioned: 0.75, minFindings: 20, minInspections: 100 },
} as const;

export interface Recipient {
  name: string;
  language: Language;
  /** Facts specific to this recipient (merged into the draft facts). */
  facts: Record<string, string | number>;
}

export interface Alert {
  id: string;
  type: AlertType;
  accountId: string;
  accountName: string;
  severity: AlertSeverity;
  title: string;
  explanation: string;
  evidence: { label: string; value: string }[];
  /** Grounding facts for drafts. Flat primitives only, so the LLM and the validator see the same thing. */
  facts: Record<string, string | number>;
  /** Fact keys whose values must appear in any draft (the anti-hallucination check uses these). */
  keyFactKeys: string[];
  recipients: Recipient[];
  findingId?: string;
}

function pctInt(n: number): number {
  return Math.round(n * 100);
}

function firstName(full: string): string {
  return full.split(' ')[0] ?? full;
}

function money(n: number): string {
  return `$${n.toLocaleString('en-US')}`;
}

export function formatSeconds(s: number): string {
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

// --- Rule 1 ---------------------------------------------------------------
export function recordingFailureAlert(ds: Dataset, accountId: string): Alert | null {
  const acc = indexOf(ds).accountById.get(accountId);
  if (!acc) return null;
  const r = RULES.recording;
  const homes = homeFailures(ds, accountId, r.windowDays).filter((h) => h.tooShort >= r.minFailures && h.tooShortRate > r.maxTooShortRate);
  if (homes.length === 0) return null;

  const homeIds = new Set(homes.map((h) => h.propertyId));
  const cleanerById = new Map(ds.cleaners.map((c) => [c.id, c]));
  const perCleaner = new Map<string, { failures: number; inspections: number }>();
  for (const i of indexOf(ds).inspectionsByAccount.get(accountId) ?? []) {
    if (i.dayAgo >= r.windowDays || !homeIds.has(i.propertyId)) continue;
    const row = perCleaner.get(i.cleanerId) ?? { failures: 0, inspections: 0 };
    row.inspections++;
    if (i.failureReason === 'inspection too short') row.failures++;
    perCleaner.set(i.cleanerId, row);
  }
  const homeList = homes.map((h) => h.name).join(', ');
  const recipients: Recipient[] = [...perCleaner.entries()]
    .filter(([, v]) => v.failures > 0)
    .sort((a, b) => b[1].failures - a[1].failures)
    .map(([id, v]) => {
      const c = cleanerById.get(id);
      const name = c?.name ?? id;
      return {
        name,
        language: c?.language ?? 'en',
        facts: {
          cleanerName: name,
          cleanerFirstName: firstName(name),
          cleanerFailures: v.failures,
          cleanerInspections: v.inspections,
        },
      };
    });
  const totalTooShort = homes.reduce((s, h) => s + h.tooShort, 0);
  const totalInspections = homes.reduce((s, h) => s + h.inspections, 0);
  const worst = homes[0];
  return {
    id: `${accountId}:recording_failures`,
    type: 'recording_failures',
    accountId,
    accountName: acc.name,
    severity: 'high',
    title: `${homes.length} ${homes.length === 1 ? 'home fails' : 'homes fail'} with “inspection too short”`,
    explanation: `${homeList} ${homes.length === 1 ? 'has' : 'have'} more than ${pctInt(r.maxTooShortRate)}% of recordings failing as “inspection too short” over the last ${r.windowDays} days. All of them were recorded by ${recipients.map((x) => x.name).join(' and ')}. This is a coaching problem, not a product problem: the walk-through stops before the rooms are covered.`,
    evidence: [
      ...homes.map((h) => ({ label: h.name, value: `${h.tooShort} of ${h.inspections} too short (${pctInt(h.tooShortRate)}%)` })),
      { label: 'Recorded by', value: recipients.map((x) => x.name).join(', ') },
    ],
    facts: {
      account: acc.name,
      homeList,
      homeCount: homes.length,
      tooShortFailures: totalTooShort,
      inspectionsAtThoseHomes: totalInspections,
      worstHome: worst?.name ?? '',
      worstHomeRatePct: worst ? pctInt(worst.tooShortRate) : 0,
      windowDays: r.windowDays,
    },
    keyFactKeys: ['cleanerFailures', 'homeList'],
    recipients,
  };
}

// --- Rule 2 ---------------------------------------------------------------
export function coverageDropAlert(ds: Dataset, accountId: string): Alert | null {
  const acc = indexOf(ds).accountById.get(accountId);
  if (!acc) return null;
  const r = RULES.coverage;
  const recent = coverageBetween(ds, accountId, 0, r.recentDays - 1);
  const prior = coverageBetween(ds, accountId, r.priorFrom, r.priorTo);
  if (recent.turnovers === 0 || recent.coverage >= r.threshold) return null;
  // A drop needs a healthy "before"; a brand-new account with low coverage is an onboarding issue (rule 4).
  if (prior.turnovers === 0 || prior.coverage < r.priorMin) return null;

  const turnovers = (indexOf(ds).turnoversByAccount.get(accountId) ?? []).filter((t) => t.dayAgo < r.recentDays);
  const insByTurnover = new Set((indexOf(ds).inspectionsByAccount.get(accountId) ?? []).map((i) => i.turnoverId));
  const byType = new Map<string, { total: number; inspected: number }>();
  for (const t of turnovers) {
    const row = byType.get(t.taskType) ?? { total: 0, inspected: 0 };
    row.total++;
    if (insByTurnover.has(t.id)) row.inspected++;
    byType.set(t.taskType, row);
  }
  let gapType = NEW_TASK_TYPE;
  let gap = { total: 0, inspected: 0 };
  for (const [type, row] of byType) {
    const missedHere = row.total - row.inspected;
    if (missedHere > gap.total - gap.inspected) {
      gapType = type;
      gap = row;
    }
  }
  const uninspected = gap.total - gap.inspected;
  const recentPct = pctInt(recent.coverage);
  const priorPct = pctInt(prior.coverage);
  return {
    id: `${accountId}:coverage_drop`,
    type: 'coverage_drop',
    accountId,
    accountName: acc.name,
    severity: 'high',
    title: `Coverage fell from ${priorPct}% to ${recentPct}%`,
    explanation: `Over the last ${r.recentDays} days only ${recentPct}% of turnovers were inspected, down from ${priorPct}% before. ${
      uninspected === gap.total ? `None of the ${gap.total}` : `${uninspected} of the ${gap.total}`
    } “${gapType}” tasks ${uninspected === gap.total ? 'has' : 'have'} an inspection, which usually means the recording link is not attached to that task type in ${acc.pms}.`,
    evidence: [
      { label: `Last ${r.recentDays} days`, value: `${recent.inspections} inspections / ${recent.turnovers} turnovers (${recentPct}%)` },
      { label: `Days ${r.priorFrom}–${r.priorTo}`, value: `${prior.inspections} / ${prior.turnovers} (${priorPct}%)` },
      { label: `“${gapType}” tasks`, value: `${gap.inspected} of ${gap.total} inspected` },
    ],
    facts: {
      account: acc.name,
      pms: acc.pms,
      opsLeadName: acc.opsLead.name,
      opsLeadFirstName: firstName(acc.opsLead.name),
      coverageNowPct: recentPct,
      coveragePriorPct: priorPct,
      recentDays: r.recentDays,
      newTaskType: gapType,
      uninspectedTasks: uninspected,
      newTaskTotal: gap.total,
    },
    keyFactKeys: ['coverageNowPct', 'coveragePriorPct', 'newTaskType'],
    recipients: [{ name: acc.opsLead.name, language: 'en', facts: {} }],
  };
}

// --- Rule 3 ---------------------------------------------------------------
export function claimClockAlerts(ds: Dataset, accountId: string): Alert[] {
  const idx = indexOf(ds);
  const acc = idx.accountById.get(accountId);
  if (!acc) return [];
  const r = RULES.claim;
  const out: Alert[] = [];
  for (const f of idx.findingsByAccount.get(accountId) ?? []) {
    if (f.severity !== 'MAJOR' || f.comparison !== 'new' || f.actioned) continue;
    const day = f.detectedDaysAgo;
    if (day < r.minDay || day > r.maxDay) continue;
    const prop = idx.propertyById.get(f.propertyId);
    const insp = ds.inspections.find((i) => i.id === f.inspectionId);
    const turnover = insp ? ds.turnovers.find((t) => t.id === insp.turnoverId) : undefined;
    const res = turnover ? ds.reservations.find((x) => x.id === turnover.reservationId) : undefined;
    const daysLeft = r.maxDay - day;
    const deadline = new Date(ds.now + daysLeft * DAY_MS).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const home = prop?.name ?? f.propertyId;
    out.push({
      id: `${accountId}:claim_clock:${f.id}`,
      type: 'claim_clock',
      accountId,
      accountName: acc.name,
      severity: 'critical',
      title: `Claim clock: day ${day} of ${r.maxDay} at ${home}`,
      explanation: `A MAJOR new damage finding (“${f.description}”) was detected ${day} days ago and has not been turned into a work order or claim. Airbnb and Vrbo damage claims must be filed within ${r.maxDay} days, so ${daysLeft} days are left to file.`,
      evidence: [
        { label: 'Finding', value: `${f.description} (${f.room})` },
        { label: 'Severity / comparison', value: `${f.severity} · ${f.category} · ${f.comparison}` },
        { label: 'Estimated cost', value: money(f.estimatedCost) },
        { label: 'Deadline', value: `${deadline} (${daysLeft} days left)` },
      ],
      facts: {
        account: acc.name,
        opsLeadFirstName: firstName(acc.opsLead.name),
        home,
        room: f.room,
        description: f.description,
        dayNumber: day,
        claimWindowDays: r.maxDay,
        daysLeft,
        deadline,
        estimatedCost: f.estimatedCost,
        guest: res?.guest ?? 'Guest on file',
        checkIn: res ? shortDate(ds.now, res.checkInDaysAgo) : '',
        checkOut: res ? shortDate(ds.now, res.checkOutDaysAgo) : '',
        videoTimestamp: formatSeconds(f.video_timestamp_seconds),
      },
      keyFactKeys: ['daysLeft', 'estimatedCost', 'home'],
      recipients: [{ name: acc.opsLead.name, language: 'en', facts: {} }],
      findingId: f.id,
    });
  }
  return out;
}

// --- Rule 4 ---------------------------------------------------------------
export function stalledOnboardingAlert(ds: Dataset, accountId: string): Alert | null {
  const acc = indexOf(ds).accountById.get(accountId);
  if (!acc) return null;
  const r = RULES.onboarding;
  const { baselined, homes } = baselineCoverage(ds, accountId);
  if (homes === 0 || acc.connectedDaysAgo <= r.minDaysConnected) return null;
  const share = baselined / homes;
  if (share >= r.minBaselineShare) return null;
  const pct = pctInt(share);
  return {
    id: `${accountId}:stalled_onboarding`,
    type: 'stalled_onboarding',
    accountId,
    accountName: acc.name,
    severity: 'medium',
    title: `Onboarding stalled: ${baselined} of ${homes} homes have a baseline`,
    explanation: `${acc.name} connected ${acc.pms} ${acc.connectedDaysAgo} days ago, but only ${baselined} of ${homes} homes (${pct}%) have a baseline recording. Without a baseline RapidEye cannot tell new damage from old, so most of their turnovers are not being inspected yet.`,
    evidence: [
      { label: 'Connected', value: `${acc.connectedDaysAgo} days ago via ${acc.pms}` },
      { label: 'Homes with baseline', value: `${baselined} of ${homes} (${pct}%)` },
      { label: 'Target', value: `≥ ${pctInt(r.minBaselineShare)}% by day ${r.minDaysConnected}` },
    ],
    facts: {
      account: acc.name,
      pms: acc.pms,
      opsLeadFirstName: firstName(acc.opsLead.name),
      homes,
      baselinedHomes: baselined,
      baselinePct: pct,
      remainingHomes: homes - baselined,
      connectedDays: acc.connectedDaysAgo,
      callMinutes: 15,
    },
    keyFactKeys: ['baselinedHomes', 'homes'],
    recipients: [{ name: acc.opsLead.name, language: 'en', facts: {} }],
  };
}

// --- Rule 5 ---------------------------------------------------------------
export function expansionAlert(ds: Dataset, accountId: string): Alert | null {
  const acc = indexOf(ds).accountById.get(accountId);
  if (!acc || acc.tier !== 'Photos') return null;
  const r = RULES.expansion;
  const h = healthScore(ds, accountId);
  const m = h.current;
  const { baselined, homes } = baselineCoverage(ds, accountId);
  if (homes === 0 || baselined / homes < RULES.onboarding.minBaselineShare) return null;
  if (m.inspections < r.minInspections || m.findings < r.minFindings) return null;
  if (m.checklist < r.minChecklist || m.far < r.minActioned) return null;
  const checklistPct = pctInt(m.checklist);
  const actionedPct = pctInt(m.far);
  return {
    id: `${accountId}:expansion`,
    type: 'expansion',
    accountId,
    accountName: acc.name,
    severity: 'opportunity',
    title: `Ready for Operations: ${checklistPct}% checklist completion`,
    explanation: `${acc.name} is on the Photos tier but uses it like an Operations customer: ${checklistPct}% checklist completion and ${actionedPct}% of findings turned into work orders over the last 14 days. Video and owner reports would put that work in front of their owners.`,
    evidence: [
      { label: 'Checklist completion (14d)', value: `${checklistPct}%` },
      { label: 'Findings actioned (14d)', value: `${m.actioned} of ${m.findings} (${actionedPct}%)` },
      { label: 'Inspections (14d)', value: String(m.inspections) },
      { label: 'Tier', value: `${acc.tier} · ${homes} homes` },
    ],
    facts: {
      account: acc.name,
      opsLeadFirstName: firstName(acc.opsLead.name),
      tier: acc.tier,
      upgradeTier: 'Operations',
      homes,
      checklistPct,
      actionedPct,
      findings14: m.findings,
      actioned14: m.actioned,
      inspections14: m.inspections,
      windowDays: 14,
    },
    keyFactKeys: ['checklistPct', 'actionedPct'],
    recipients: [{ name: acc.opsLead.name, language: 'en', facts: {} }],
  };
}

export function alertsForAccount(ds: Dataset, accountId: string): Alert[] {
  const list: Alert[] = [];
  const push = (a: Alert | null) => {
    if (a) list.push(a);
  };
  list.push(...claimClockAlerts(ds, accountId));
  push(recordingFailureAlert(ds, accountId));
  push(coverageDropAlert(ds, accountId));
  push(stalledOnboardingAlert(ds, accountId));
  push(expansionAlert(ds, accountId));
  return list.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

export function allAlerts(ds: Dataset): Alert[] {
  return ds.accounts.flatMap((a) => alertsForAccount(ds, a.id));
}

/** Facts sent to the draft engine: the alert's facts plus the chosen recipient's. */
export function draftFactsFor(alert: Alert, recipientIndex = 0): Record<string, string | number> {
  const rec = alert.recipients[recipientIndex] ?? alert.recipients[0];
  return { ...alert.facts, ...(rec?.facts ?? {}) };
}
