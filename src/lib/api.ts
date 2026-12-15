/**
 * Optional Cloudflare Worker backend. Everything degrades silently to in-browser "Local mode".
 */
export const API_BASE: string = (import.meta.env?.VITE_API_BASE ?? '').replace(/\/+$/, '');

export type ApiMode = 'checking' | 'connected' | 'local';

/** Skip the Worker while the browser says it is offline: no failed request, so no console noise. */
export function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

let statusPromise: Promise<ApiMode> | null = null;
/** Agent endpoints the connected Worker advertises in /health. An older deployed Worker advertises none, so we never call a route it lacks. */
let agents: string[] = [];
let tracesOn = false;

/** Allows tests to force Local mode by blocking the Worker (`?local=1` in the URL). */
function forcedLocal(): boolean {
  try {
    return typeof location !== 'undefined' && new URLSearchParams(location.search).has('local');
  } catch {
    return false;
  }
}

/** `localStorage.tp-agents = 'off'` ignores the Worker's agent routes, so tests see the template path even when a live Worker has real model keys. */
function agentsOff(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('tp-agents') === 'off';
  } catch {
    return false;
  }
}

export async function fetchWithTimeout(url: string, init: RequestInit, ms: number, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetchImpl(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Ping /health once (2 s timeout). Never throws, never logs. */
export function apiStatus(): Promise<ApiMode> {
  if (!statusPromise) {
    statusPromise = (async (): Promise<ApiMode> => {
      if (!API_BASE || forcedLocal() || !isOnline()) return 'local';
      try {
        const res = await fetchWithTimeout(`${API_BASE}/health`, { method: 'GET' }, 2000);
        if (!res.ok) return 'local';
        const body = (await res.json()) as { ok?: boolean; agents?: unknown };
        tracesOn = (body as { traces?: unknown }).traces === true;
        agents = agentsOff() ? [] : Array.isArray(body.agents) ? body.agents.filter((a): a is string => typeof a === 'string') : [];
        return body.ok ? 'connected' : 'local';
      } catch {
        return 'local';
      }
    })();
  }
  return statusPromise;
}

export interface UsageToday {
  calls: number;
  llm: number;
  fallbacks: number;
  cap: number;
}

export async function fetchUsage(): Promise<UsageToday | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline()) return null;
  try {
    const res = await fetchWithTimeout(`${API_BASE}/usage`, { method: 'GET' }, 2000);
    if (!res.ok) return null;
    return (await res.json()) as UsageToday;
  } catch {
    return null;
  }
}

export interface RemoteEvent {
  webhook_id: string;
  type: string;
  inspection_id: string;
  received_at: string;
}

export async function postWebhook(headers: Record<string, string>, body: string): Promise<{ status: number; result: string } | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline()) return null;
  try {
    const res = await fetchWithTimeout(
      `${API_BASE}/webhook`,
      { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'x-demo-report': '1' }, body },
      4000,
    );
    const json = (await res.json().catch(() => ({}))) as { result?: string; error?: string };
    return { status: res.status, result: json.result ?? json.error ?? 'unknown' };
  } catch {
    return null;
  }
}

export async function fetchEvents(): Promise<RemoteEvent[] | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline()) return null;
  try {
    const res = await fetchWithTimeout(`${API_BASE}/events`, { method: 'GET' }, 3000);
    if (!res.ok) return null;
    const json = (await res.json()) as { events?: RemoteEvent[] };
    return json.events ?? [];
  } catch {
    return null;
  }
}

export interface TriageLines {
  /** `template` means no model wrote the lines (no key, rate limit, or every reply failed validation). */
  source: string;
  model: string | null;
  cached: boolean;
  llmLines: number;
  lines: { id: string; why: string; count: number; cost: number }[];
}

/** Ask the Worker's Triage Agent for model-written "why it matters" lines. Null when offline or unavailable. */
export async function fetchTriageLines(accountId?: string): Promise<TriageLines | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline() || !agents.includes('triage')) return null;
  try {
    const res = await fetchWithTimeout(
      `${API_BASE}/agents/triage`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(accountId ? { accountId } : {}) },
      16_000,
    );
    if (!res.ok) return null;
    return (await res.json()) as TriageLines;
  } catch {
    return null;
  }
}

export interface CoachDraftResponse {
  source: string;
  model: string | null;
  cached: boolean;
  text: string;
  citedSteps: string[];
  language: 'en' | 'es';
  level: 'polite' | 'firm' | 'direct';
  trace?: { injectionsCaught: number; piiMasked: number; totalMs: number; fellBack: boolean };
}

/** Ask the Worker's Coaching Agent for a draft. Null when offline, unavailable, or rate-limited (the template is used instead). */
export async function fetchCoachDraft(accountId: string, cleanerId: string): Promise<CoachDraftResponse | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline() || !agents.includes('coach')) return null;
  try {
    const res = await fetchWithTimeout(
      `${API_BASE}/agents/coach`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId, cleanerId }) },
      16_000,
    );
    if (!res.ok) return null;
    const j = (await res.json()) as Partial<CoachDraftResponse>;
    return typeof j.text === 'string' ? (j as CoachDraftResponse) : null;
  } catch {
    return null;
  }
}

/** Traces the Worker stored (latest 500). Null when offline or the Worker does not serve them. */
export async function fetchTraces(): Promise<import('./traces').TraceRecord[] | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline() || !tracesOn) return null;
  try {
    const res = await fetchWithTimeout(`${API_BASE}/traces`, { method: 'GET' }, 4000);
    if (!res.ok) return null;
    return ((await res.json()) as { traces?: import('./traces').TraceRecord[] }).traces ?? [];
  } catch {
    return null;
  }
}

export interface CopilotResponse {
  answer: string;
  citations: { id: string; title: string; text: string; source: string; kind: 'runbook' | 'account' }[];
  outcome: 'answered' | 'idk' | 'refused';
  rounds: number;
  queries: string[];
  source: string;
  model?: string;
  cached: boolean;
}

export async function fetchCopilot(question: string, accountId?: string): Promise<CopilotResponse | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline() || !agents.includes('copilot')) return null;
  try {
    const res = await fetchWithTimeout(`${API_BASE}/agents/copilot`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(accountId ? { question, accountId } : { question }) }, 20_000);
    if (!res.ok) return null;
    const j = (await res.json()) as Partial<CopilotResponse>;
    return typeof j.answer === 'string' && j.outcome ? (j as CopilotResponse) : null;
  } catch {
    return null;
  }
}

export interface InsightsResponse {
  items: { id: string; summary: string; fix: string; writtenBy: string }[];
  source: string;
  model?: string;
}

export async function fetchInsights(): Promise<InsightsResponse | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline() || !agents.includes('insights')) return null;
  try {
    const res = await fetchWithTimeout(`${API_BASE}/agents/insights`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }, 20_000);
    if (!res.ok) return null;
    const j = (await res.json()) as Partial<InsightsResponse>;
    return Array.isArray(j.items) ? (j as InsightsResponse) : null;
  } catch {
    return null;
  }
}

export interface RecipeResponse {
  recipe: { id: string; event: string };
  actions: import('./recipes').Action[];
  requiresApproval: true;
}

export async function fetchRecipe(recipeId: string, accountId: string, subjectId: string): Promise<RecipeResponse | null> {
  if ((await apiStatus()) !== 'connected' || !isOnline() || !agents.includes('recipe')) return null;
  try {
    const res = await fetchWithTimeout(`${API_BASE}/agents/recipe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipeId, accountId, subjectId }) }, 20_000);
    if (!res.ok) return null;
    const j = (await res.json()) as Partial<RecipeResponse>;
    return Array.isArray(j.actions) ? (j as RecipeResponse) : null;
  } catch {
    return null;
  }
}
