/**
 * Turns RapidEye's public partner guide (markdown, fetched at runtime by the Worker, never stored in this repo) into searchable chunks.
 * Each chunk keeps its heading path, so an answer can cite the section it came from. Code samples are dropped: the prose and tables
 * carry the rules, and example JSON would only add noise to keyword search.
 */
import type { Chunk } from './rag';

export const GUIDE_URL = 'https://api.rapideyeinspections.com/docs.md';
export const MAX_CHUNK_CHARS = 1500;

function clean(line: string): string {
  return line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/`/g, '').replace(/\*\*/g, '').replace(/\s+$/, '');
}

export function chunkGuide(markdown: string): Chunk[] {
  const out: Chunk[] = [];
  let inFence = false;
  const path: string[] = [];
  let buf: string[] = [];
  let n = 0;

  const flush = () => {
    const text = buf.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    buf = [];
    if (text.length < 40) return;
    const title = path.filter(Boolean).join(' › ') || 'Introduction';
    // Split long sections at paragraph or table-row boundaries.
    let cur = '';
    const pieces: string[] = [];
    for (const part of text.split(/\n(?=\n|\| )|\n\n/)) {
      if (cur.length + part.length + 1 > MAX_CHUNK_CHARS && cur) {
        pieces.push(cur.trim());
        cur = '';
      }
      cur += (cur ? '\n' : '') + part;
    }
    if (cur.trim()) pieces.push(cur.trim());
    for (const p of pieces) {
      const body = p.length > MAX_CHUNK_CHARS * 1.5 ? p.slice(0, MAX_CHUNK_CHARS * 1.5) : p;
      out.push({ id: `guide:${++n}`, title, text: body, kind: 'runbook', origin: 'rapideye', source: `RapidEye public partner guide, "${path[path.length - 1] ?? 'Introduction'}" (${GUIDE_URL})` });
    }
  };

  for (const raw of markdown.split('\n')) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = /^(#{1,4})\s+(.*)$/.exec(raw);
    if (h) {
      flush();
      const depth = h[1]!.length;
      path.length = Math.max(0, depth - 1);
      path[depth - 1] = clean(h[2]!);
      continue;
    }
    buf.push(clean(raw));
  }
  flush();
  return out;
}
