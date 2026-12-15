import { describe, expect, it } from 'vitest';
import { DEMO_SECRET, memoryDedupeStore, signWebhook, timingSafeEqual, verifyWebhook } from '../../src/lib/webhook';

const NOW = 1_765_000_000;
const body = JSON.stringify({ type: 'inspection.failed', data: { id: 'insp_1', status: 'failed', reason: 'inspection too short' } });

async function signed(opts: { secret?: string; ts?: number; id?: string } = {}) {
  return signWebhook(opts.secret ?? DEMO_SECRET, opts.id ?? 'msg_test_1', opts.ts ?? NOW, body);
}

describe('Standard Webhooks sign/verify', () => {
  it('accepts a valid signature', async () => {
    const h = await signed();
    expect(h['webhook-signature']).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
    const r = await verifyWebhook({ ...h }, body, { secret: DEMO_SECRET, nowSec: NOW, dedupe: memoryDedupeStore() });
    expect(r.ok).toBe(true);
    expect(r.checks.map((c) => c.pass)).toEqual([true, true, true, true]);
  });

  it('rejects a tampered body', async () => {
    const h = await signed();
    const r = await verifyWebhook({ ...h }, body.replace('too short', 'cancelled'), { secret: DEMO_SECRET, nowSec: NOW });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('signature_invalid');
  });

  it('rejects the wrong secret', async () => {
    const h = await signed({ secret: 'whsec_' + btoa('some-other-secret-value') });
    const r = await verifyWebhook({ ...h }, body, { secret: DEMO_SECRET, nowSec: NOW });
    expect(r.error).toBe('signature_invalid');
  });

  it('rejects a stale timestamp (> 300 s old)', async () => {
    const h = await signed({ ts: NOW - 301 });
    const r = await verifyWebhook({ ...h }, body, { secret: DEMO_SECRET, nowSec: NOW });
    expect(r.error).toBe('timestamp_out_of_window');
  });

  it('accepts exactly 300 s old', async () => {
    const h = await signed({ ts: NOW - 300 });
    const r = await verifyWebhook({ ...h }, body, { secret: DEMO_SECRET, nowSec: NOW });
    expect(r.ok).toBe(true);
  });

  it('rejects a future timestamp (> 300 s ahead)', async () => {
    const h = await signed({ ts: NOW + 301 });
    const r = await verifyWebhook({ ...h }, body, { secret: DEMO_SECRET, nowSec: NOW });
    expect(r.error).toBe('timestamp_out_of_window');
  });

  it('rejects a duplicate webhook-id', async () => {
    const store = memoryDedupeStore();
    const h = await signed();
    const first = await verifyWebhook({ ...h }, body, { secret: DEMO_SECRET, nowSec: NOW, dedupe: store });
    const second = await verifyWebhook({ ...h }, body, { secret: DEMO_SECRET, nowSec: NOW, dedupe: store });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(second.error).toBe('duplicate');
  });

  it('does not let a forged event poison the dedupe store', async () => {
    const store = memoryDedupeStore();
    const h = await signed();
    await verifyWebhook({ ...h }, body + 'x', { secret: DEMO_SECRET, nowSec: NOW, dedupe: store });
    expect(store.size()).toBe(0);
  });

  it.each([
    ['missing signature', { 'webhook-id': 'a', 'webhook-timestamp': String(NOW) }],
    ['missing id', { 'webhook-timestamp': String(NOW), 'webhook-signature': 'v1,abc=' }],
    ['non-numeric timestamp', { 'webhook-id': 'a', 'webhook-timestamp': 'yesterday', 'webhook-signature': 'v1,abc=' }],
    ['no version prefix', { 'webhook-id': 'a', 'webhook-timestamp': String(NOW), 'webhook-signature': 'abc=' }],
    ['wrong version only', { 'webhook-id': 'a', 'webhook-timestamp': String(NOW), 'webhook-signature': 'v2,abc=' }],
  ])('rejects malformed headers: %s', async (_name, headers) => {
    const r = await verifyWebhook(headers as Record<string, string>, body, { secret: DEMO_SECRET, nowSec: NOW });
    expect(r.error).toBe('malformed_headers');
  });

  it('accepts when any of several space-separated signatures matches (key rotation)', async () => {
    const h = await signed();
    const r = await verifyWebhook({ ...h, 'webhook-signature': `v1,AAAA ${h['webhook-signature']}` }, body, { secret: DEMO_SECRET, nowSec: NOW });
    expect(r.ok).toBe(true);
  });

  it('works with a fetch Headers object', async () => {
    const h = await signed();
    const r = await verifyWebhook(new Headers({ ...h }), body, { secret: DEMO_SECRET, nowSec: NOW });
    expect(r.ok).toBe(true);
  });

  it('timingSafeEqual compares contents and lengths', () => {
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
  });
});
