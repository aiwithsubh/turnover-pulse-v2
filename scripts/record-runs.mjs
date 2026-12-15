// Records real model replies for DEMO_MODE. Run it in YOUR shell with your own keys; keys are read from the environment only.
//
//   GROQ_API_KEY=... GEMINI_API_KEY=... npm run record
//
// It runs the real orchestrator over a fixed task list against Groq and Gemini (free tiers, paced under the per-minute limits),
// and writes the raw replies to src/data/recorded-runs.json. Commit that file to switch the app into demo replay.
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (!process.env.GROQ_API_KEY && !process.env.GEMINI_API_KEY) {
  console.error('Set GROQ_API_KEY and/or GEMINI_API_KEY in your shell first. Nothing was recorded.');
  process.exit(1);
}
const here = dirname(fileURLToPath(import.meta.url));
const out = join(mkdtempSync(join(tmpdir(), 'tp-record-')), 'record.mjs');
await build({ entryPoints: [join(here, 'record-runs.entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'warning', resolveExtensions: ['.ts', '.js', '.json'] });
await import(pathToFileURL(out).href);
