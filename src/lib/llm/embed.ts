/**
 * Gemini embeddings (free tier) for semantic retrieval. gemini-embedding-2 takes the task as a text prefix, not a taskType field
 * (https://ai.google.dev/gemini-api/docs/embeddings). Vectors are L2-normalised and stored as int8 to keep the cached copy small.
 */
import { EMBED_MODEL } from './models.config';

export const EMBED_DIMS = 768;
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

export function docText(c: { title: string; text: string }): string {
  return `title: ${c.title} | text: ${c.text}`.slice(0, 3000);
}

export function queryText(q: string): string {
  return `task: question answering | query: ${q.slice(0, 400)}`;
}

export function normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return n === 0 ? v : v.map((x) => x / n);
}

export async function embedBatch(fetchFn: (url: string, init: RequestInit) => Promise<Response>, key: string, texts: string[]): Promise<number[][]> {
  const res = await fetchFn(`${ENDPOINT}/${EMBED_MODEL}:batchEmbedContents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ requests: texts.map((t) => ({ model: `models/${EMBED_MODEL}`, content: { parts: [{ text: t }] }, outputDimensionality: EMBED_DIMS })) }),
  });
  if (!res.ok) {
    // Keep a short, secret-free hint (Google's error message names the quota that was hit).
    const hint = await res.text().then((t) => (JSON.parse(t) as { error?: { message?: string } }).error?.message ?? '').catch(() => '');
    throw new Error(`embed_http_${res.status}${hint ? `: ${hint.replace(/\s+/g, ' ').slice(0, 110)}` : ''}`);
  }
  const j = (await res.json()) as { embeddings?: { values?: number[] }[] };
  const out = (j.embeddings ?? []).map((e) => normalize(e.values ?? []));
  if (out.length !== texts.length || out.some((v) => v.length === 0)) throw new Error('embed_shape');
  return out;
}

export function packVectors(vs: number[][]): string {
  return JSON.stringify(vs.map((v) => v.map((x) => Math.round(x * 127))));
}

export function unpackVectors(raw: string): number[][] {
  return (JSON.parse(raw) as number[][]).map((v) => v.map((x) => x / 127));
}
