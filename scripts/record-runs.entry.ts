import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { coachingForAccount } from '../src/lib/coaching';
import { DEFAULT_SEED, generateDataset } from '../src/lib/generator';
import { recordingProvider, type Recording } from '../src/lib/llm/replay';
import { buildProviders } from '../src/lib/llm/providers';
import { EXAMPLE_QUESTIONS } from '../src/data/examples';
import { orchestrate, type Task } from '../src/lib/orchestrator';

const ds = generateDataset(DEFAULT_SEED);
const sink: Recording[] = [];
const providers = buildProviders({ fetch, groqKey: process.env.GROQ_API_KEY, geminiKey: process.env.GEMINI_API_KEY }).map((p) => recordingProvider(p, (r) => sink.push(r)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// ~7 calls a minute, under the free-tier per-minute limits.
const PACE_MS = 9000;

const tasks: Task[] = [{ type: 'triage' }, ...ds.accounts.map((a): Task => ({ type: 'triage', accountId: a.id }))];
for (const a of ds.accounts) {
  const n = a.id === 'lakeside' ? 6 : 1;
  for (const c of coachingForAccount(ds, a.id).filter((x) => x.needsCoaching).slice(0, n)) tasks.push({ type: 'coach', accountId: a.id, cleanerId: c.cleanerId });
}

tasks.push({ type: 'insights' });
for (const q of EXAMPLE_QUESTIONS) tasks.push({ type: 'copilot', question: q });

async function runTask(t: Task, deps: { providers: typeof providers }) {
  switch (t.type) {
    case 'coach':
      return orchestrate(ds, t, deps);
    case 'copilot':
      return orchestrate(ds, t, deps);
    case 'insights':
      return orchestrate(ds, t, deps);
    case 'recipe':
      return orchestrate(ds, t, deps);
    case 'triage':
      return orchestrate(ds, t, deps);
  }
}

for (const [i, t] of tasks.entries()) {
  const before = sink.length;
  // No cache and no limiter here: every task makes a real call, paced by the sleep below.
  const deps = { providers };
  const res = await runTask(t, deps);
  const why = res.trace.fellBack ? ' [' + [...new Set(('draft' in res ? res.draft.attempts : 'result' in res ? res.result.attempts : []).filter((a) => !a.ok).map((a) => `${a.provider}:${a.reason ?? 'failed'}`))].join(', ') + ']' : '';
  console.log(`[${i + 1}/${tasks.length}] ${t.type} ${'accountId' in t && t.accountId ? t.accountId : 'all'} -> ${res.trace.provider}${res.trace.fellBack ? ' (template fallback)' : ''}${why}, ${sink.length - before} reply recorded`);
  if (i < tasks.length - 1) await sleep(PACE_MS);
}

// The bundle runs from a temp folder, so resolve from the repo root (record.sh and npm both start there).
const path = resolve(process.cwd(), 'src/data/recorded-runs.json');
const unique = [...new Map(sink.map((r) => [r.key, r])).values()];
writeFileSync(path, JSON.stringify(unique, null, 1) + '\n');
console.log(`Wrote ${unique.length} recordings to src/data/recorded-runs.json. Review it, then commit it to switch the app to demo replay.`);
