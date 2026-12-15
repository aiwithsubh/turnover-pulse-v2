/* eslint-disable @typescript-eslint/no-explicit-any -- tool results are untyped JSON in these tests */
import { describe, expect, it } from 'vitest';
import { callTool, decodeCursor, encodeCursor, handleRpc, listTools, TOOLS } from '../../src/lib/mcp/tools';
import { seeded } from './fixtures';

const ds = seeded();
const data = (name: string, args: unknown = {}) => {
  const r = callTool(ds, name, args);
  if (!r.ok) throw new Error(`${name}: ${r.message}`);
  return r.data as Record<string, any>;
};

describe('mock RapidEye MCP tools', () => {
  it('exposes the six tools, and only create_task is not read-only', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(['list_accounts', 'list_inspections', 'get_findings', 'get_checklist_results', 'get_baseline_coverage', 'create_task']);
    expect(TOOLS.filter((t) => !t.readOnly).map((t) => t.name)).toEqual(['create_task']);
    for (const t of listTools()) expect(t.inputSchema.additionalProperties).toBe(false);
  });

  it('list_accounts returns all six with health and FAR', () => {
    const out = data('list_accounts');
    expect(out.items).toHaveLength(6);
    const lk = out.items.find((a: any) => a.id === 'lakeside');
    expect(lk.health_status).toBe('at_risk');
    expect(lk.far).toBeLessThan(0.4);
    expect(out.items.find((a: any) => a.id === 'gulf').baseline_coverage).toBeLessThan(0.2);
  });

  it('list_inspections pages with an opaque cursor and never repeats a row', () => {
    const first = data('list_inspections', { account_id: 'pine', limit: 25 });
    expect(first.items).toHaveLength(25);
    expect(first.next_cursor).toBeTypeOf('string');
    const second = data('list_inspections', { account_id: 'pine', limit: 25, cursor: first.next_cursor });
    const ids = new Set([...first.items, ...second.items].map((i: any) => i.id));
    expect(ids.size).toBe(first.items.length + second.items.length);
    expect(first.total_count).toBe(second.total_count);
  });

  it('list_inspections filters by status', () => {
    const out = data('list_inspections', { account_id: 'lakeside', status: 'failed', limit: 200 });
    expect(out.items.length).toBeGreaterThan(0);
    expect(out.items.every((i: any) => i.status === 'failed' && typeof i.failure_reason === 'string')).toBe(true);
  });

  it('get_findings by account and by inspection; un-actioned filter returns only `new`', () => {
    const fresh = data('get_findings', { account_id: 'lakeside', status: 'new', limit: 200 });
    expect(fresh.items.length).toBeGreaterThan(0);
    expect(fresh.items.every((f: any) => f.status === 'new')).toBe(true);
    const one = fresh.items[0];
    const byInsp = data('get_findings', { inspection_id: one.inspection_id });
    expect(byInsp.items.some((f: any) => f.id === one.id)).toBe(true);
  });

  it('get_checklist_results counts match the inspection', () => {
    const insp = ds.inspections.find((i) => i.status === 'completed' && i.checklistCounts.verified > 0);
    if (!insp) throw new Error('fixture');
    const out = data('get_checklist_results', { inspection_id: insp.id });
    expect(out.items.filter((x: any) => x.state === 'verified')).toHaveLength(insp.checklistCounts.verified);
  });

  it('get_baseline_coverage shows the stalled account', () => {
    const out = data('get_baseline_coverage', { account_id: 'gulf' });
    expect(out.baselined).toBe(12);
    expect(out.without_baseline).toBe(85 - 12);
    expect(out.homes_without_baseline.length).toBeLessThanOrEqual(25);
  });

  it('create_task is a dry run and refuses real writes', () => {
    const f = ds.findings.find((x) => x.category === 'damage');
    if (!f) throw new Error('fixture');
    const out = data('create_task', { finding_id: f.id });
    expect(out.dry_run).toBe(true);
    expect(out.would_create.department).toBe('maintenance');
    const refused = callTool(ds, 'create_task', { finding_id: f.id, dry_run: false });
    expect(refused).toMatchObject({ ok: false, code: 'forbidden' });
  });

  it('validates arguments', () => {
    expect(callTool(ds, 'list_inspections', {})).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(callTool(ds, 'list_inspections', { account_id: 'pine', limit: 9999 })).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(callTool(ds, 'list_inspections', { account_id: 'pine', status: 'bogus' })).toMatchObject({ ok: false });
    expect(callTool(ds, 'list_inspections', { account_id: 'pine', extra: 1 })).toMatchObject({ ok: false });
    expect(callTool(ds, 'list_inspections', { account_id: 'nope' })).toMatchObject({ ok: false, code: 'not_found' });
    expect(callTool(ds, 'list_inspections', { account_id: 'pine', cursor: 'garbage' })).toMatchObject({ ok: false });
    expect(callTool(ds, 'nope', {})).toMatchObject({ ok: false, code: 'unknown_tool' });
  });

  it('cursor round-trips and rejects junk', () => {
    expect(decodeCursor(encodeCursor(150))).toBe(150);
    expect(decodeCursor('!!!')).toBeNull();
    expect(decodeCursor(btoa('o:-1'))).toBeNull();
  });
});

describe('JSON-RPC', () => {
  it('initialize, tools/list and tools/call', () => {
    const init = handleRpc(ds, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(init).toMatchObject({ id: 1, result: { serverInfo: { name: 'turnover-pulse-mock-rapideye' } } });
    const list = handleRpc(ds, { jsonrpc: '2.0', id: 2, method: 'tools/list' }) as any;
    expect(list.result.tools).toHaveLength(6);
    const call = handleRpc(ds, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_accounts', arguments: {} } }) as any;
    expect(call.result.isError).toBe(false);
    expect(call.result.structuredContent.items).toHaveLength(6);
  });

  it('tool errors come back as isError results, protocol errors as JSON-RPC errors', () => {
    const bad = handleRpc(ds, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_findings', arguments: { status: 'bogus' } } }) as any;
    expect(bad.result.isError).toBe(true);
    expect(handleRpc(ds, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope' } })).toMatchObject({ error: { code: -32602 } });
    expect(handleRpc(ds, { jsonrpc: '2.0', id: 6, method: 'nope' })).toMatchObject({ error: { code: -32601 } });
    expect(handleRpc(ds, { not: 'rpc' })).toMatchObject({ error: { code: -32600 } });
    expect(handleRpc(ds, [])).toMatchObject({ error: { code: -32600 } });
  });

  it('notifications get no response', () => {
    expect(handleRpc(ds, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  });
});
