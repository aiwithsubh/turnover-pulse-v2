// Mock RapidEye MCP server: the tools, as pure functions over a Dataset.
// The shapes mirror RapidEye's public API (snake_case fields, cursor pagination, the same enums), so the
// command center can later point at the real MCP server or API by swapping the transport. // mock schema
import { baselineCoverage } from '../analytics';
import { buildChecklist } from '../generator';
import { farForAccount } from '../far';
import { healthScore, indexOf } from '../score';
import type { Dataset, Finding, FindingStatus, Inspection, InspectionStatus } from '../types';

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_SERVER_INFO = { name: 'turnover-pulse-mock-rapideye', version: '1.0.0' } as const;

type JsonSchema = {
  type: 'object';
  properties: Record<string, { type: 'string' | 'integer' | 'boolean'; description: string; enum?: readonly string[]; minimum?: number; maximum?: number }>;
  required?: readonly string[];
  additionalProperties: false;
};

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  /** Read-only tools never change anything. A tool that is not read-only is a dry run unless a person approves. */
  readOnly: boolean;
  run: (ds: Dataset, args: Record<string, unknown>) => unknown;
}

export type ToolResult = { ok: true; data: unknown } | { ok: false; code: 'unknown_tool' | 'invalid_request' | 'not_found' | 'forbidden'; message: string };

const MAX_PAGE = 200;
const DEFAULT_PAGE = 50;
const INSPECTION_STATUSES: readonly InspectionStatus[] = ['pending', 'recording', 'processing', 'completed', 'failed'];
const FINDING_STATUSES: readonly FindingStatus[] = ['new', 'accepted', 'task_created', 'claimed', 'dismissed'];
const DEPARTMENTS = ['maintenance', 'cleaning', 'inventory'] as const;

// ---------------------------------------------------------------------------
// Pagination: an opaque cursor, as in the public API. Callers must not build one themselves.

export function encodeCursor(offset: number): string {
  return btoa(`o:${offset}`);
}

export function decodeCursor(cursor: string): number | null {
  try {
    const m = /^o:(\d{1,7})$/.exec(atob(cursor));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function page<T>(rows: T[], args: Record<string, unknown>): { items: T[]; next_cursor?: string } | { error: string } {
  const limit = typeof args.limit === 'number' ? args.limit : DEFAULT_PAGE;
  let offset = 0;
  if (typeof args.cursor === 'string') {
    const o = decodeCursor(args.cursor);
    if (o === null) return { error: 'cursor is malformed: send back the next_cursor you were given, unchanged' };
    offset = o;
  }
  const items = rows.slice(offset, offset + limit);
  return offset + limit < rows.length ? { items, next_cursor: encodeCursor(offset + limit) } : { items };
}

// ---------------------------------------------------------------------------
// Shapes

function inspectionOut(i: Inspection) {
  return {
    id: i.id,
    account_id: i.accountId,
    property_id: i.propertyId,
    cleaner_id: i.cleanerId,
    status: i.status,
    ...(i.failureReason ? { failure_reason: i.failureReason } : {}),
    days_ago: i.dayAgo,
    created_at: new Date(i.createdAt).toISOString(),
    checklist_counts: i.checklistCounts,
    has_report: i.hasReport,
    ...(i.deliveryReason ? { delivery_reason: i.deliveryReason } : {}),
    finding_count: i.findingIds.length,
  };
}

function findingOut(f: Finding) {
  return {
    id: f.id,
    inspection_id: f.inspectionId,
    account_id: f.accountId,
    property_id: f.propertyId,
    description: f.description,
    room: f.room,
    severity: f.severity,
    category: f.category,
    comparison: f.comparison,
    video_timestamp_seconds: f.video_timestamp_seconds,
    detected_days_ago: f.detectedDaysAgo,
    status: f.status,
    ...(f.dismissReason ? { dismiss_reason: f.dismissReason } : {}),
    claimable: f.claimable,
    estimated_cost_usd: f.estimatedCost,
  };
}

function need(ds: Dataset, accountId: unknown): string | null {
  return typeof accountId === 'string' && indexOf(ds).accountById.has(accountId) ? accountId : null;
}

// ---------------------------------------------------------------------------
// Tools

export const TOOLS: readonly ToolDef[] = [
  {
    name: 'list_accounts',
    description: 'List the property-management accounts, with health score, FAR (findings actioned rate, last 14 days), baseline coverage and renewal date.',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run(ds) {
      return {
        items: ds.accounts.map((a) => {
          const h = healthScore(ds, a.id);
          const bc = baselineCoverage(ds, a.id);
          return {
            id: a.id,
            name: a.name,
            pms: a.pms,
            tier: a.tier,
            homes: a.homeCount,
            rollout_stage: a.rolloutStage,
            renewal_in_days: a.renewalInDays,
            health_score: Math.round(h.score * 10) / 10,
            health_status: h.status,
            far: Math.round(h.current.far * 1000) / 1000,
            findings_delivered_14d: h.current.findings,
            baseline_coverage: bc.homes ? Math.round((bc.baselined / bc.homes) * 1000) / 1000 : 0,
          };
        }),
      };
    },
  },
  {
    name: 'list_inspections',
    description: 'List inspections for one account, newest first. Pages with limit and cursor.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        account_id: { type: 'string', description: 'Account id from list_accounts.' },
        status: { type: 'string', description: 'Only inspections in this status.', enum: INSPECTION_STATUSES },
        since_days: { type: 'integer', description: 'Only inspections from the last N days.', minimum: 1, maximum: 60 },
        limit: { type: 'integer', description: `Page size, 1 to ${MAX_PAGE}. Default ${DEFAULT_PAGE}.`, minimum: 1, maximum: MAX_PAGE },
        cursor: { type: 'string', description: 'The previous page\'s next_cursor, unchanged.' },
      },
      required: ['account_id'],
      additionalProperties: false,
    },
    run(ds, args) {
      const acc = need(ds, args.account_id);
      if (!acc) return { error: 'not_found: unknown account_id' };
      let rows = (indexOf(ds).inspectionsByAccount.get(acc) ?? []).slice();
      if (typeof args.status === 'string') rows = rows.filter((i) => i.status === args.status);
      if (typeof args.since_days === 'number') rows = rows.filter((i) => i.dayAgo < (args.since_days as number));
      rows.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
      const p = page(rows, args);
      if ('error' in p) return p;
      return { items: p.items.map(inspectionOut), ...(p.next_cursor ? { next_cursor: p.next_cursor } : {}), total_count: rows.length };
    },
  },
  {
    name: 'get_findings',
    description: 'Findings for one inspection, or for one account (newest first). Filter by status to see what is still un-actioned.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        inspection_id: { type: 'string', description: 'Findings of this inspection.' },
        account_id: { type: 'string', description: 'Findings of this account (use instead of inspection_id).' },
        status: { type: 'string', description: 'Only findings in this status.', enum: FINDING_STATUSES },
        limit: { type: 'integer', description: `Page size, 1 to ${MAX_PAGE}. Default ${DEFAULT_PAGE}.`, minimum: 1, maximum: MAX_PAGE },
        cursor: { type: 'string', description: 'The previous page\'s next_cursor, unchanged.' },
      },
      additionalProperties: false,
    },
    run(ds, args) {
      let rows: Finding[];
      if (typeof args.inspection_id === 'string') {
        rows = ds.findings.filter((f) => f.inspectionId === args.inspection_id);
        if (!rows.length && !ds.inspections.some((i) => i.id === args.inspection_id)) return { error: 'not_found: unknown inspection_id' };
      } else {
        const acc = need(ds, args.account_id);
        if (!acc) return { error: 'invalid_request: send inspection_id or a known account_id' };
        rows = (indexOf(ds).findingsByAccount.get(acc) ?? []).slice().sort((a, b) => a.detectedDaysAgo - b.detectedDaysAgo || (a.id < b.id ? -1 : 1));
      }
      if (typeof args.status === 'string') rows = rows.filter((f) => f.status === args.status);
      const p = page(rows, args);
      if ('error' in p) return p;
      return { items: p.items.map(findingOut), ...(p.next_cursor ? { next_cursor: p.next_cursor } : {}), total_count: rows.length };
    },
  },
  {
    name: 'get_checklist_results',
    description: 'Per-item checklist results for one inspection: verified, missed, explained, not_checked or pending.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: { inspection_id: { type: 'string', description: 'Inspection id.' } },
      required: ['inspection_id'],
      additionalProperties: false,
    },
    run(ds, args) {
      const insp = ds.inspections.find((i) => i.id === args.inspection_id);
      if (!insp) return { error: 'not_found: unknown inspection_id' };
      const c = buildChecklist(insp, ds.now);
      return { inspection_id: insp.id, status: c.status, counts: insp.checklistCounts, items: c.items };
    },
  },
  {
    name: 'get_baseline_coverage',
    description: 'How many of an account\'s homes have a baseline, and how many have none. A home with no baseline cannot be inspected.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: { account_id: { type: 'string', description: 'Account id from list_accounts.' } },
      required: ['account_id'],
      additionalProperties: false,
    },
    run(ds, args) {
      const acc = need(ds, args.account_id);
      if (!acc) return { error: 'not_found: unknown account_id' };
      const props = ds.properties.filter((p) => p.accountId === acc);
      const bc = baselineCoverage(ds, acc);
      const far = farForAccount(ds, acc, 0, 6);
      return {
        account_id: acc,
        homes: bc.homes,
        baselined: bc.baselined,
        without_baseline: bc.homes - bc.baselined,
        coverage: bc.homes ? Math.round((bc.baselined / bc.homes) * 1000) / 1000 : 0,
        homes_without_baseline: props.filter((p) => p.baselineCount === 0).slice(0, 25).map((p) => ({ id: p.id, name: p.name })),
        far_last_7_days: far.delivered ? Math.round(far.far * 1000) / 1000 : null,
      };
    },
  },
  {
    name: 'create_task',
    description: 'Create a task (work order) in the account\'s PMS from a finding. This is a DRY RUN: it returns what would be created and changes nothing. A real write needs a person to approve it.',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        finding_id: { type: 'string', description: 'Finding id.' },
        department: { type: 'string', description: 'Which team gets the task.', enum: DEPARTMENTS },
        note: { type: 'string', description: 'Optional note for the assignee, up to 500 characters.' },
        dry_run: { type: 'boolean', description: 'Must be true or omitted. Real writes are not available in this mock.' },
      },
      required: ['finding_id'],
      additionalProperties: false,
    },
    run(ds, args) {
      if (args.dry_run === false) return { error: 'forbidden: writes are dry-run only until a person approves them' };
      const f = ds.findings.find((x) => x.id === args.finding_id);
      if (!f) return { error: 'not_found: unknown finding_id' };
      const dept = typeof args.department === 'string' ? args.department : f.category === 'damage' ? 'maintenance' : f.category === 'cleaning' ? 'cleaning' : 'inventory';
      const prop = ds.properties.find((p) => p.id === f.propertyId);
      return {
        dry_run: true,
        would_create: {
          title: `${f.room}: ${f.description}`,
          department: dept,
          property_id: f.propertyId,
          property_name: prop?.name ?? null,
          finding_id: f.id,
          inspection_id: f.inspectionId,
          severity: f.severity,
          note: typeof args.note === 'string' ? args.note.slice(0, 500) : null,
        },
      };
    },
  },
];

// ---------------------------------------------------------------------------
// Dispatch with argument validation

function validate(def: ToolDef, args: unknown): string | null {
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  const a = args as Record<string, unknown>;
  const props = def.inputSchema.properties;
  for (const key of Object.keys(a)) if (!(key in props)) return `unknown argument: ${key}`;
  for (const key of def.inputSchema.required ?? []) if (a[key] === undefined) return `missing required argument: ${key}`;
  for (const [key, spec] of Object.entries(props)) {
    const v = a[key];
    if (v === undefined) continue;
    if (spec.type === 'string' && typeof v !== 'string') return `${key} must be a string`;
    if (spec.type === 'boolean' && typeof v !== 'boolean') return `${key} must be a boolean`;
    if (spec.type === 'integer') {
      if (typeof v !== 'number' || !Number.isInteger(v)) return `${key} must be an integer`;
      if (spec.minimum !== undefined && v < spec.minimum) return `${key} must be at least ${spec.minimum}`;
      if (spec.maximum !== undefined && v > spec.maximum) return `${key} must be at most ${spec.maximum}`;
    }
    if (spec.enum && !spec.enum.includes(v as string)) return `${key} must be one of: ${spec.enum.join(', ')}`;
    if (typeof v === 'string' && v.length > 2000) return `${key} is too long`;
  }
  return null;
}

export function callTool(ds: Dataset, name: string, args: unknown): ToolResult {
  const def = TOOLS.find((t) => t.name === name);
  if (!def) return { ok: false, code: 'unknown_tool', message: `unknown tool: ${name}` };
  const bad = validate(def, args);
  if (bad) return { ok: false, code: 'invalid_request', message: bad };
  const out = def.run(ds, (args ?? {}) as Record<string, unknown>) as { error?: string };
  if (out && typeof out === 'object' && 'error' in out && typeof out.error === 'string') {
    const code = out.error.startsWith('not_found') ? 'not_found' : out.error.startsWith('forbidden') ? 'forbidden' : 'invalid_request';
    return { ok: false, code, message: out.error.replace(/^[a-z_]+: /, '') };
  }
  return { ok: true, data: out };
}

export function listTools() {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { readOnlyHint: t.readOnly, destructiveHint: false, idempotentHint: true },
  }));
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 handler (MCP Streamable HTTP, one request in, one JSON response out)

interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export type RpcResponse =
  | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
  | { jsonrpc: '2.0'; id: string | number | null; error: { code: number; message: string } };

/** Returns `null` for a notification (no id), which gets an empty 202 on the wire. */
export function handleRpc(ds: Dataset, body: unknown): RpcResponse | null {
  const req = body as RpcRequest;
  const isObj = typeof body === 'object' && body !== null && !Array.isArray(body);
  const id = isObj && (typeof req.id === 'string' || typeof req.id === 'number') ? req.id : null;
  const fail = (code: number, message: string): RpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (!isObj || req.jsonrpc !== '2.0' || typeof req.method !== 'string') return fail(-32600, 'Invalid Request');
  const hasId = req.id !== undefined;

  switch (req.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: MCP_SERVER_INFO,
          instructions: 'Mock of RapidEye\'s MCP server over synthetic data. Read-only; create_task is a dry run.',
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: listTools() } };
    case 'tools/call': {
      const p = (req.params ?? {}) as { name?: unknown; arguments?: unknown };
      if (typeof p.name !== 'string') return fail(-32602, 'tools/call needs a tool name');
      const r = callTool(ds, p.name, p.arguments);
      if (!r.ok && r.code === 'unknown_tool') return fail(-32602, r.message);
      const text = r.ok ? JSON.stringify(r.data) : `${r.code}: ${r.message}`;
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], ...(r.ok ? { structuredContent: r.data } : {}), isError: !r.ok } };
    }
    default:
      return hasId ? fail(-32601, `Method not found: ${req.method}`) : null;
  }
}
