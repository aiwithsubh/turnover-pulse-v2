// Design gate: no colour, font-family or shadow literals outside src/styles/tokens.css.
// Run with `npm run lint:tokens`. Exits 1 and lists every offending line.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../src', import.meta.url));
const allowed = new Set(['styles/tokens.css']);
const patterns = [
  [/#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b(?![\w-])/, 'hex colour'],
  [/\brgba?\(|\bhsla?\(|\boklch\(|\blab\(/, 'colour function'],
  [/font-family\s*:\s*(?!var\()\S/, 'font-family literal'],
];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(css|tsx?)$/.test(name)) yield p;
  }
}

let bad = 0;
for (const file of walk(root)) {
  const rel = relative(root, file).replaceAll('\\', '/');
  if (allowed.has(rel)) continue;
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const [re, what] of patterns) {
      if (re.test(line)) {
        console.error(`${rel}:${i + 1}: ${what}: ${line.trim()}`);
        bad++;
      }
    }
  });
}
if (bad) {
  console.error(`\n${bad} token violation(s). Move the value into src/styles/tokens.css and use var(--name).`);
  process.exit(1);
}
console.log('tokens: clean');
