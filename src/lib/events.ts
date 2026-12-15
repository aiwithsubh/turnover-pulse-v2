import { buildChecklist, evidenceFor, LAKESIDE_PATTERN_CLEANERS, LAKESIDE_PATTERN_HOMES } from './generator';
import type {
  Checklist,
  ChecklistCounts,
  Dataset,
  DeliveryReason,
  FailureReason,
  Finding,
  FindingCategory,
  FindingComparison,
  FindingSeverity,
  Inspection,
  InspectionStatus,
  Turnover,
} from './types';

export type EventType = 'inspection.recording_completed' | 'inspection.completed' | 'inspection.failed';

export interface PayloadFinding {
  id: string;
  description: string;
  room: string;
  severity: FindingSeverity;
  category: FindingCategory;
  comparison: FindingComparison;
  evidence: { before: { url: string }[]; after: { url: string }[] };
  video_timestamp_seconds: number;
}

export interface InspectionEventData {
  id: string;
  status: InspectionStatus;
  property_id: string;
  property_name: string;
  cleaner_id: string;
  cleaner_name: string;
  started_at: string;
  reason?: FailureReason;
  checklist?: Checklist;
  report?: { findings: PayloadFinding[] };
  delivery?: { sent: boolean; reason: DeliveryReason };
  report_url?: string;
  video_url?: string;
  completed_at?: string;
}

export interface WebhookEnvelope {
  type: EventType;
  timestamp: string;
  data: InspectionEventData;
}

const LIVE_PREFIX = 'insp_live_';

function liveCount(ds: Dataset): number {
  return ds.inspections.filter((i) => i.id.startsWith(LIVE_PREFIX)).length;
}

/** Pick the home and cleaner for a demo event. Lakeside events land on the planted problem homes. */
function target(ds: Dataset, accountId: string, n: number): { propertyId: string; propertyName: string; cleanerId: string; cleanerName: string } {
  let props = ds.properties.filter((p) => p.accountId === accountId && p.baselineCount > 0);
  let cleaners = ds.cleaners.filter((c) => c.accountId === accountId);
  if (accountId === 'lakeside') {
    props = props.filter((p) => LAKESIDE_PATTERN_HOMES.includes(p.name));
    cleaners = cleaners.filter((c) => LAKESIDE_PATTERN_CLEANERS.includes(c.name));
  }
  const p = props[n % Math.max(1, props.length)];
  const c = cleaners[n % Math.max(1, cleaners.length)];
  if (!p || !c) throw new Error(`no demo target for ${accountId}`);
  return { propertyId: p.id, propertyName: p.name, cleanerId: c.id, cleanerName: c.name };
}

export function buildEvent(ds: Dataset, accountId: string, type: EventType, nowMs: number = ds.now): WebhookEnvelope {
  const n = liveCount(ds);
  const t = target(ds, accountId, n);
  const id = `${LIVE_PREFIX}${accountId}_${n + 1}`;
  const startedAt = new Date(nowMs - 40 * 60_000).toISOString();
  const base: InspectionEventData = {
    id,
    status: 'processing',
    property_id: t.propertyId,
    property_name: t.propertyName,
    cleaner_id: t.cleanerId,
    cleaner_name: t.cleanerName,
    started_at: startedAt,
  };

  if (type === 'inspection.failed') {
    return { type, timestamp: new Date(nowMs).toISOString(), data: { ...base, status: 'failed', reason: 'inspection too short' } };
  }

  if (type === 'inspection.recording_completed') {
    const counts: ChecklistCounts = { verified: 5, missed: 0, explained: 0, not_checked: 0, pending: 3 };
    return {
      type,
      timestamp: new Date(nowMs).toISOString(),
      data: { ...base, status: 'processing', checklist: buildChecklist({ id, checklistCounts: counts, status: 'processing' }, nowMs) },
    };
  }

  const findingId = `fnd_${id}_1`;
  const counts: ChecklistCounts = { verified: 7, missed: 1, explained: 0, not_checked: 0, pending: 0 };
  return {
    type,
    timestamp: new Date(nowMs).toISOString(),
    data: {
      ...base,
      status: 'completed',
      checklist: buildChecklist({ id, checklistCounts: counts, status: 'completed' }, nowMs),
      report: {
        findings: [
          {
            id: findingId,
            description: 'Burn mark on kitchen countertop next to the stove',
            room: 'Kitchen',
            severity: 'MODERATE',
            category: 'damage',
            comparison: 'new',
            evidence: evidenceFor(findingId, 'Kitchen'),
            video_timestamp_seconds: 96,
          },
        ],
      },
      delivery: { sent: true, reason: 'findings' },
      report_url: `synthetic://reports/${id}?expires_in=900`,
      video_url: `synthetic://videos/${id}?expires_in=900`,
      completed_at: new Date(nowMs).toISOString(),
    },
  };
}

const DEMO_FINDING_COST = 650;

/**
 * Apply a verified event to the dataset, the way a receiver would update its own store.
 * Returns a new Dataset object (inputs are not mutated) so React sees the change.
 */
export function applyEvent(ds: Dataset, env: WebhookEnvelope): Dataset {
  const d = env.data;
  const prop = ds.properties.find((p) => p.id === d.property_id);
  if (!prop) return ds;
  const existing = ds.inspections.find((i) => i.id === d.id);
  const counts: ChecklistCounts = d.checklist?.counts
    ? { ...d.checklist.counts }
    : { verified: 0, missed: 0, explained: 0, not_checked: d.status === 'failed' ? 8 : 0, pending: 0 };

  const newFindings: Finding[] = (d.report?.findings ?? []).map((pf) => ({
    id: pf.id,
    inspectionId: d.id,
    accountId: prop.accountId,
    propertyId: prop.id,
    description: pf.description,
    room: pf.room,
    severity: pf.severity,
    category: pf.category,
    comparison: pf.comparison,
    evidence: pf.evidence,
    video_timestamp_seconds: pf.video_timestamp_seconds,
    detectedDaysAgo: 0,
    actioned: false,
    status: 'new',
    claimable: pf.category === 'damage' && pf.comparison === 'new',
    estimatedCost: DEMO_FINDING_COST,
  }));

  const inspection: Inspection = {
    id: d.id,
    accountId: prop.accountId,
    propertyId: prop.id,
    turnoverId: existing?.turnoverId ?? `${d.id}-t`,
    cleanerId: d.cleaner_id,
    dayAgo: 0,
    createdAt: ds.now,
    status: d.status,
    checklistCounts: counts,
    hasReport: d.status === 'completed' && Boolean(d.report),
    findingIds: newFindings.map((f) => f.id),
  };
  if (d.reason) inspection.failureReason = d.reason;
  if (d.delivery) inspection.deliveryReason = d.delivery.reason;

  let turnovers = ds.turnovers;
  if (!existing) {
    const t: Turnover = {
      id: inspection.turnoverId,
      accountId: prop.accountId,
      propertyId: prop.id,
      reservationId: `${d.id}-r`,
      cleanerId: d.cleaner_id,
      dayAgo: 0,
      taskType: 'Standard turnover',
    };
    turnovers = [...ds.turnovers, t];
  }
  const inspections = existing ? ds.inspections.map((i) => (i.id === d.id ? inspection : i)) : [...ds.inspections, inspection];
  return { ...ds, turnovers, inspections, findings: [...ds.findings, ...newFindings.filter((f) => !ds.findings.some((x) => x.id === f.id))] };
}

export function newWebhookId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `msg_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
