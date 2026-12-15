import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { postWebhook } from '../lib/api';
import { applyEvent, buildEvent, newWebhookId, type EventType, type WebhookEnvelope } from '../lib/events';
import { actOnFindings } from '../lib/far';
import type { Trace } from '../lib/harness';
import { toRecord, type TraceRecord } from '../lib/traces';
import { DEFAULT_SEED, generateDataset } from '../lib/generator';
import { healthScore } from '../lib/score';
import type { Dataset, DismissReason, FindingStatus } from '../lib/types';
import { DEMO_SECRET, memoryDedupeStore, signWebhook, verifyWebhook, type Check, type WebhookHeaders } from '../lib/webhook';

export type ApprovalAction = 'approved' | 'edited_approved' | 'rejected';

/** One human decision on a draft. Nothing is ever sent; this is the audit record. */
export interface ApprovalEntry {
  key: number;
  at: number;
  accountId: string;
  cleanerId: string;
  cleanerName: string;
  action: ApprovalAction;
  /** What the agent wrote and what the person approved (differ when edited). */
  original: string;
  final: string;
  source: string;
}

export type DeliveryKind = 'send' | 'replay' | 'tamper';

export interface LogEntry {
  key: number;
  kind: DeliveryKind;
  type: EventType;
  accountId: string;
  webhookId: string;
  ok: boolean;
  checks: Check[];
  scoreBefore?: number;
  scoreAfter?: number;
  remote?: string;
  at: number;
}

interface Delivery {
  headers: WebhookHeaders;
  body: string;
  envelope: WebhookEnvelope;
  accountId: string;
}

interface DemoState {
  ds: Dataset;
  log: LogEntry[];
  last: Delivery | null;
  lastPayload: string | null;
  busy: boolean;
  deltas: Record<string, { before: number; after: number }>;
  sendEvent: (accountId: string, type: EventType) => Promise<void>;
  replay: () => Promise<void>;
  tamper: () => Promise<void>;
  reset: () => void;
  approvals: ApprovalEntry[];
  /** Agent runs made in this browser session (template or replay). Worker runs come from /traces. */
  traces: TraceRecord[];
  addTrace: (t: Trace) => void;
  decide: (entry: Omit<ApprovalEntry, 'key' | 'at'>) => void;
  /** Record a decision on findings (accept, task, claim, dismiss). Moves the findings actioned rate. */
  act: (ids: string[], status: Exclude<FindingStatus, 'new'>, reason?: DismissReason) => void;
}

const Ctx = createContext<DemoState | null>(null);

export function DemoProvider({ children, initial }: { children: ReactNode; initial?: Dataset }) {
  const [ds, setDs] = useState<Dataset>(() => initial ?? generateDataset(DEFAULT_SEED));
  const [log, setLog] = useState<LogEntry[]>([]);
  const [last, setLast] = useState<Delivery | null>(null);
  const [lastPayload, setLastPayload] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deltas, setDeltas] = useState<Record<string, { before: number; after: number }>>({});
  const [approvals, setApprovals] = useState<ApprovalEntry[]>([]);
  const [traces, setTraces] = useState<TraceRecord[]>([]);
  const dedupe = useRef(memoryDedupeStore());
  // Latest dataset for async handlers; every setDs call below updates it first.
  const dsRef = useRef(ds);
  const keyRef = useRef(0);

  /** Run a delivery through the same verify function a real receiver uses, then apply it if valid. */
  const deliver = useCallback(async (kind: DeliveryKind, d: Delivery) => {
    setBusy(true);
    try {
      const result = await verifyWebhook(d.headers as unknown as Record<string, string>, d.body, {
        secret: DEMO_SECRET,
        dedupe: dedupe.current,
      });
      const entry: LogEntry = {
        key: ++keyRef.current,
        kind,
        type: d.envelope.type,
        accountId: d.accountId,
        webhookId: d.headers['webhook-id'],
        ok: result.ok,
        checks: result.checks,
        at: Date.now(),
      };
      if (result.ok) {
        const current = dsRef.current;
        const before = healthScore(current, d.accountId).score;
        // Apply what the receiver parsed from the verified body, not the sender's object.
        const next = applyEvent(current, JSON.parse(d.body) as WebhookEnvelope);
        const after = healthScore(next, d.accountId).score;
        entry.scoreBefore = before;
        entry.scoreAfter = after;
        dsRef.current = next;
        setDs(next);
        setDeltas((prev) => ({ ...prev, [d.accountId]: { before: prev[d.accountId]?.before ?? before, after } }));
      }
      const remote = await postWebhook(d.headers as unknown as Record<string, string>, d.body);
      if (remote) entry.remote = `${remote.status} ${remote.result}`;
      setLog((prev) => [entry, ...prev].slice(0, 25));
    } finally {
      setBusy(false);
    }
  }, []);

  const sendEvent = useCallback(
    async (accountId: string, type: EventType) => {
      const envelope = buildEvent(dsRef.current, accountId, type, dsRef.current.now);
      const body = JSON.stringify(envelope);
      const headers = await signWebhook(DEMO_SECRET, newWebhookId(), Math.floor(Date.now() / 1000), body);
      const d: Delivery = { headers, body, envelope, accountId };
      setLast(d);
      setLastPayload(JSON.stringify({ headers, body: envelope }, null, 2));
      await deliver('send', d);
    },
    [deliver],
  );

  const replay = useCallback(async () => {
    if (last) await deliver('replay', last);
  }, [deliver, last]);

  const tamper = useCallback(async () => {
    if (!last) return;
    const env = JSON.parse(last.body) as WebhookEnvelope;
    // An attacker edits the body but cannot re-sign it without the secret.
    env.data.property_name = `${env.data.property_name} (edited)`;
    if (env.data.reason) env.data.reason = 'analysis cancelled';
    await deliver('tamper', { ...last, body: JSON.stringify(env), envelope: env });
  }, [deliver, last]);

  const reset = useCallback(() => {
    const fresh = generateDataset(DEFAULT_SEED);
    dedupe.current.clear();
    dsRef.current = fresh;
    setDs(fresh);
    setLog([]);
    setLast(null);
    setLastPayload(null);
    setDeltas({});
    setApprovals([]);
    setTraces([]);
  }, []);

  const addTrace = useCallback((t: Trace) => {
    setTraces((prev) => [toRecord(t, 'browser', `b${++keyRef.current}`, Date.now()), ...prev].slice(0, 200));
  }, []);

  const decide = useCallback((entry: Omit<ApprovalEntry, 'key' | 'at'>) => {
    setApprovals((prev) => [{ ...entry, key: ++keyRef.current, at: Date.now() }, ...prev]);
  }, []);

  const act = useCallback((ids: string[], status: Exclude<FindingStatus, 'new'>, reason?: DismissReason) => {
    const next = actOnFindings(dsRef.current, ids, status, reason);
    dsRef.current = next;
    setDs(next);
  }, []);

  const value = useMemo<DemoState>(
    () => ({ ds, log, last, lastPayload, busy, deltas, sendEvent, replay, tamper, reset, act, approvals, decide, traces, addTrace }),
    [ds, log, last, lastPayload, busy, deltas, sendEvent, replay, tamper, reset, act, approvals, decide, traces, addTrace],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useDemo(): DemoState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useDemo outside DemoProvider');
  return v;
}
