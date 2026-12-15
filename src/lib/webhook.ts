/**
 * Standard Webhooks (https://www.standardwebhooks.com) signing and verification with WebCrypto.
 * The same `verifyWebhook` runs in the browser demo, in the unit tests and in the Cloudflare Worker.
 *
 *   signed content = `${webhook-id}.${webhook-timestamp}.${body}`
 *   webhook-signature = "v1,<base64 HMAC-SHA256(secret, signed content)>"  (space-separated list allowed)
 */

export const TOLERANCE_SECONDS = 300;
export const SECRET_PREFIX = 'whsec_';

/** Demo-only secret for the in-browser panel. A real receiver keeps its secret server-side. */
export const DEMO_SECRET = 'whsec_dHVybm92ZXItcHVsc2UtZGVtby1zZWNyZXQtMjAyNg==';

export interface WebhookHeaders {
  'webhook-id': string;
  'webhook-timestamp': string;
  'webhook-signature': string;
}

const enc = new TextEncoder();

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] as number);
  return btoa(bin);
}

/** "whsec_<base64>" -> raw key bytes. A secret without the prefix is used as raw UTF-8. */
export function secretToKeyBytes(secret: string): Uint8Array {
  if (secret.startsWith(SECRET_PREFIX)) return base64ToBytes(secret.slice(SECRET_PREFIX.length));
  return enc.encode(secret);
}

async function hmacSha256(keyBytes: Uint8Array, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data) as BufferSource);
  return new Uint8Array(sig);
}

/** Constant-time comparison: always looks at every byte, so timing does not reveal where a mismatch is. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

export async function signWebhook(secret: string, id: string, timestampSec: number, body: string): Promise<WebhookHeaders> {
  const sig = await hmacSha256(secretToKeyBytes(secret), `${id}.${timestampSec}.${body}`);
  return { 'webhook-id': id, 'webhook-timestamp': String(timestampSec), 'webhook-signature': `v1,${bytesToBase64(sig)}` };
}

export type CheckName = 'headers' | 'timestamp' | 'signature' | 'duplicate';

export interface Check {
  name: CheckName;
  pass: boolean;
  detail: string;
}

export interface VerifyResult {
  ok: boolean;
  checks: Check[];
  /** First failing check, if any. */
  error?: 'malformed_headers' | 'timestamp_out_of_window' | 'signature_invalid' | 'duplicate';
}

/** Remembers webhook ids already processed. Delivery is at-least-once, so the same event can arrive twice. */
export interface DedupeStore {
  has(id: string): boolean | Promise<boolean>;
  add(id: string): void | Promise<void>;
}

export function memoryDedupeStore(): DedupeStore & { clear(): void; size(): number } {
  const seen = new Set<string>();
  return { has: (id) => seen.has(id), add: (id) => void seen.add(id), clear: () => seen.clear(), size: () => seen.size };
}

export interface VerifyOptions {
  secret: string;
  dedupe?: DedupeStore;
  /** Current time in seconds (injectable for tests). */
  nowSec?: number;
  toleranceSec?: number;
}

function getHeader(h: Headers | Record<string, string | undefined>, name: string): string | undefined {
  if (typeof (h as Headers).get === 'function') return (h as Headers).get(name) ?? undefined;
  const rec = h as Record<string, string | undefined>;
  return rec[name] ?? rec[name.toLowerCase()];
}

export async function verifyWebhook(
  headers: Headers | Record<string, string | undefined>,
  body: string,
  opts: VerifyOptions,
): Promise<VerifyResult> {
  const checks: Check[] = [];
  const tolerance = opts.toleranceSec ?? TOLERANCE_SECONDS;
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);

  const id = getHeader(headers, 'webhook-id');
  const ts = getHeader(headers, 'webhook-timestamp');
  const sigHeader = getHeader(headers, 'webhook-signature');
  const sigs = (sigHeader ?? '')
    .split(' ')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const comma = s.indexOf(',');
      return comma > 0 ? { version: s.slice(0, comma), value: s.slice(comma + 1) } : null;
    });
  const tsNum = ts !== undefined && /^\d{1,12}$/.test(ts) ? Number(ts) : NaN;
  const v1 = sigs.filter((s): s is { version: string; value: string } => s !== null && s.version === 'v1' && s.value.length > 0);

  if (!id || id.length > 256 || !Number.isFinite(tsNum) || v1.length === 0 || sigs.some((s) => s === null)) {
    checks.push({ name: 'headers', pass: false, detail: 'Missing or malformed webhook-id / webhook-timestamp / webhook-signature' });
    return { ok: false, checks, error: 'malformed_headers' };
  }
  checks.push({ name: 'headers', pass: true, detail: `webhook-id ${id}` });

  const skew = now - tsNum;
  if (Math.abs(skew) > tolerance) {
    checks.push({
      name: 'timestamp',
      pass: false,
      detail: skew > 0 ? `Timestamp is ${skew}s old (limit ${tolerance}s)` : `Timestamp is ${-skew}s in the future (limit ${tolerance}s)`,
    });
    return { ok: false, checks, error: 'timestamp_out_of_window' };
  }
  checks.push({ name: 'timestamp', pass: true, detail: `Within ${tolerance}s window (${Math.abs(skew)}s ${skew >= 0 ? 'old' : 'ahead'})` });

  const expected = await hmacSha256(secretToKeyBytes(opts.secret), `${id}.${tsNum}.${body}`);
  let match = false;
  for (const s of v1) {
    let given: Uint8Array;
    try {
      given = base64ToBytes(s.value);
    } catch {
      continue;
    }
    // Check every candidate (no early exit) so timing does not depend on which one matched.
    if (timingSafeEqual(expected, given)) match = true;
  }
  if (!match) {
    checks.push({ name: 'signature', pass: false, detail: 'HMAC-SHA256 does not match (constant-time compare)' });
    return { ok: false, checks, error: 'signature_invalid' };
  }
  checks.push({ name: 'signature', pass: true, detail: 'HMAC-SHA256 matches (constant-time compare)' });

  if (opts.dedupe) {
    if (await opts.dedupe.has(id)) {
      checks.push({ name: 'duplicate', pass: false, detail: `Already processed ${id}: ignored (at-least-once delivery)` });
      return { ok: false, checks, error: 'duplicate' };
    }
    await opts.dedupe.add(id);
  }
  checks.push({ name: 'duplicate', pass: true, detail: 'First delivery of this webhook-id' });
  return { ok: true, checks };
}
