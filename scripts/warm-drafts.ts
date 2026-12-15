/**
 * Pre-generate and cache an LLM draft for every seeded demo alert (each tone, each recipient,
 * and English + Spanish for cleaner notes), so the live demo shows LLM text instantly.
 *
 *   VITE_API_BASE=https://turnover-pulse-api.<you>.workers.dev npm run warm-drafts
 *   ... npm run warm-drafts -- --fresh   (ignore the cache, e.g. after adding Groq / Gemini keys)
 *
 * Run it on the day of the demo: claim deadlines and stay dates are relative to today, so the
 * cache key (a hash of the facts) changes from one day to the next.
 */
import { allAlerts } from '../src/lib/alerts';
import { draftRequestBody } from '../src/lib/draft';
import { DEFAULT_SEED, generateDataset } from '../src/lib/generator';
import type { Tone } from '../src/lib/templates';
import type { Language } from '../src/lib/types';

const args = process.argv.slice(2);
const fresh = args.includes('--fresh');
const base = (process.env.VITE_API_BASE ?? args.find((a) => !a.startsWith('--')) ?? '').replace(/\/+$/, '');
if (!base) {
  console.error('Set VITE_API_BASE (or pass the Worker URL as the first argument).');
  process.exit(2);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ds = generateDataset(DEFAULT_SEED);
const jobs: { label: string; body: ReturnType<typeof draftRequestBody> }[] = [];
for (const alert of allAlerts(ds)) {
  alert.recipients.forEach((rec, recipientIndex) => {
    const languages: Language[] = alert.type === 'recording_failures' ? ['en', 'es'] : ['en'];
    for (const tone of ['friendly', 'direct'] as Tone[]) {
      for (const language of languages) {
        jobs.push({
          label: `${alert.accountName} · ${alert.type} · ${rec.name} · ${tone} · ${language}`,
          body: draftRequestBody(alert, { tone, language, recipientIndex, regenerate: fresh }),
        });
      }
    }
  });
}

console.log(`Warming ${jobs.length} drafts on ${base}\n`);
let failures = 0;
for (const job of jobs) {
  let source = 'error';
  let note = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${base}/draft`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(job.body),
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json()) as { source?: string; model?: string; cached?: boolean; reason?: string };
      source = json.source ?? `http_${res.status}`;
      note = json.cached ? 'cached' : (json.model ?? json.reason ?? '');
      if (json.reason === 'rate_limited') {
        await sleep(61_000); // per-IP limit is 10/min: wait for the next minute and retry
        continue;
      }
      if (!json.cached) await sleep(6_500); // stay under 10 calls/minute
      break;
    } catch (e) {
      note = e instanceof Error ? e.message : String(e);
    }
  }
  const ok = source !== 'template' && !source.startsWith('http_') && source !== 'error';
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${source.padEnd(10)} ${note.padEnd(26)} ${job.label}`);
}

console.log(`\n${jobs.length - failures}/${jobs.length} drafts cached from an LLM.`);
if (failures > 0) {
  console.log('Drafts without an LLM version will show the built-in template (by design, never an error).');
  process.exit(1);
}
