/**
 * Deterministic orchestrator. It decides which agent runs, injects the tenant (account id) itself, lets each agent call only
 * its own tools, runs the guards, and returns the result with a trace. No model decides routing or tenancy.
 */
import { factsForCoaching, runCoachingAgent, templateNote, type CoachDraft, type CoachFacts } from './agents/coaching';
import { runTriageAgent, type TriageResult } from './agents/triage';
import { runCopilot, type CopilotResult, type SemanticIndex } from './agents/copilot';
import { runInsights, type InsightsResult } from './agents/insights';
import { coachingForAccount, type CleanerCoaching } from './coaching';
import { claimSummary } from './claim';
import { callTool as mcpCall } from './mcp/tools';
import { accountChunks, runbookChunks, type Chunk } from './rag';
import { isClosing, isCritical, isMissed, opsEmail, ownerNote, RECIPES, type Action, type Recipe, type RecipeId } from './recipes';
import { roughEdges } from './requests';
import { guardUntrusted, Recorder, type Trace } from './harness';
import type { Attempt, GenerateDeps } from './llm/core';
import { triageGroups } from './triage';
import type { Dataset } from './types';

export type Task =
  | { type: 'triage'; accountId?: string }
  | { type: 'coach'; accountId: string; cleanerId: string }
  | { type: 'copilot'; question: string; accountId?: string }
  | { type: 'insights' }
  | { type: 'recipe'; recipeId: RecipeId; accountId: string; subjectId: string };

/** Each agent may call only these tools. Anything else is refused and recorded. */
export const AGENT_TOOLS: Record<AgentName, readonly string[]> = {
  triage: ['triage_groups'],
  coach: ['coaching_facts'],
  copilot: ['kb_search', 'account_facts'],
  insights: ['request_themes'],
  recipe: ['recipe_match', 'pms_create_task_dry_run', 'claim_packet', 'owner_note', 'ops_email', 'coaching_facts'],
};

type AgentName = 'triage' | 'coach' | 'copilot' | 'insights' | 'recipe';

/** Extra passages (the live RapidEye guide, loaded by the Worker) and whether to ask a model for a query rewrite first. */
export interface CopilotExtras {
  extraChunks?: Chunk[];
  rewriteFirst?: boolean;
  semantic?: SemanticIndex;
}

export class OrchestratorError extends Error {
  constructor(
    public code: 'unknown_account' | 'unknown_cleaner' | 'tool_not_allowed' | 'unknown_recipe' | 'recipe_condition_not_met',
    message: string,
  ) {
    super(message);
  }
}

function callTool<T>(rec: Recorder, agent: AgentName, name: string, fn: () => T, detail?: (r: T) => string): T {
  if (!AGENT_TOOLS[agent].includes(name)) throw new OrchestratorError('tool_not_allowed', `${agent} may not call ${name}`);
  return rec.step('tool', name, fn, detail);
}

export interface CoachOutcome {
  type: 'coach';
  draft: CoachDraft;
  cleaner: CleanerCoaching;
  facts: CoachFacts;
  trace: Trace;
}
export interface CopilotOutcome {
  type: 'copilot';
  result: CopilotResult;
  trace: Trace;
}
export interface InsightsOutcome {
  type: 'insights';
  result: InsightsResult;
  trace: Trace;
}
export interface RecipeOutcome {
  type: 'recipe';
  recipe: Recipe;
  actions: Action[];
  /** Always true: nothing a recipe produces is sent or written until a person approves it. */
  requiresApproval: true;
  trace: Trace;
}
export interface TriageOutcome {
  type: 'triage';
  result: TriageResult;
  trace: Trace;
}

export async function orchestrate(ds: Dataset, task: { type: 'coach'; accountId: string; cleanerId: string }, deps: GenerateDeps): Promise<CoachOutcome>;
export async function orchestrate(ds: Dataset, task: { type: 'triage'; accountId?: string }, deps: GenerateDeps): Promise<TriageOutcome>;
export async function orchestrate(ds: Dataset, task: { type: 'copilot'; question: string; accountId?: string }, deps: GenerateDeps & CopilotExtras): Promise<CopilotOutcome>;
export async function orchestrate(ds: Dataset, task: { type: 'insights' }, deps: GenerateDeps): Promise<InsightsOutcome>;
export async function orchestrate(ds: Dataset, task: { type: 'recipe'; recipeId: RecipeId; accountId: string; subjectId: string }, deps: GenerateDeps): Promise<RecipeOutcome>;
export async function orchestrate(ds: Dataset, task: Task, deps: GenerateDeps & CopilotExtras): Promise<CoachOutcome | TriageOutcome | CopilotOutcome | InsightsOutcome | RecipeOutcome> {
  if (task.type !== 'insights' && task.accountId !== undefined && !ds.accounts.some((a) => a.id === task.accountId)) throw new OrchestratorError('unknown_account', 'unknown account');

  if (task.type === 'recipe') {
    const rec = new Recorder('recipe', task.accountId);
    const recipe = RECIPES.find((r) => r.id === task.recipeId);
    if (!recipe) throw new OrchestratorError('unknown_recipe', 'unknown recipe');
    // The condition is re-checked here, in code. The caller only names a subject; it cannot make a recipe fire on one that does not match.
    const subject = callTool(rec, 'recipe', 'recipe_match', () => {
      if (recipe.subject === 'finding') {
        const f = ds.findings.find((x) => x.id === task.subjectId && x.accountId === task.accountId);
        return f && (recipe.id === 'finding_critical' ? isCritical(f) : isClosing(f)) ? { finding: f } : null;
      }
      const i = ds.inspections.find((x) => x.id === task.subjectId && x.accountId === task.accountId);
      return i && isMissed(i) ? { inspection: i } : null;
    }, (r) => (r ? 'condition met' : 'condition not met'));
    if (!subject) throw new OrchestratorError('recipe_condition_not_met', 'the subject does not match this recipe');

    const actions: Action[] = [];
    let attempts: Attempt[] = [];
    let provider = 'template';
    let model: string | null = null;
    const f = subject.finding;
    const home = f ? (ds.properties.find((p) => p.id === f.propertyId)?.name ?? f.propertyId) : '';
    const claim = () => callTool(rec, 'recipe', 'claim_packet', () => claimSummary(ds, f!), () => 'packet built');
    if (f && recipe.id === 'finding_critical') {
      const r = callTool(rec, 'recipe', 'pms_create_task_dry_run', () => mcpCall(ds, 'create_task', { finding_id: f.id, dry_run: true }), (x) => (x.ok ? 'dry run only' : x.code));
      if (r.ok) actions.push({ kind: 'pms_task', title: 'PMS work order (dry run)', status: 'dry_run', target: `${ds.accounts.find((a) => a.id === f.accountId)?.pms ?? 'PMS'} · ${home}`, source: 'tool', body: JSON.stringify(r.data, null, 2) });
      actions.push({ kind: 'owner_note', title: 'Owner notification (draft)', status: 'draft', target: `Owner of ${home}`, source: 'template', body: callTool(rec, 'recipe', 'owner_note', () => ownerNote(ds, f), () => 'drafted') });
      actions.push({ kind: 'claim_packet', title: 'Claim packet', status: 'draft', target: `Ops lead, ${ds.accounts.find((a) => a.id === f.accountId)?.opsLead.name ?? ''}`, source: 'template', body: claim() });
    } else if (f && recipe.id === 'claim_closing') {
      actions.push({ kind: 'claim_packet', title: 'Claim packet', status: 'draft', target: `Ops lead, ${ds.accounts.find((a) => a.id === f.accountId)?.opsLead.name ?? ''}`, source: 'template', body: claim() });
      actions.push({ kind: 'ops_email', title: 'Email to the ops lead (draft)', status: 'draft', target: ds.accounts.find((a) => a.id === f.accountId)?.opsLead.name ?? 'Ops lead', source: 'template', body: callTool(rec, 'recipe', 'ops_email', () => opsEmail(ds, f), () => 'drafted') });
    } else if (subject.inspection) {
      const insp = subject.inspection;
      // The coaching note is written by the Coaching Agent through this same orchestrator, so its guardrails apply.
      const coach = await rec.stepAsync('llm', 'coaching_agent', () => orchestrate(ds, { type: 'coach', accountId: task.accountId, cleanerId: insp.cleanerId }, deps), (o) => ({ ok: o.draft.source !== 'template', detail: o.draft.source === 'template' ? 'template fallback' : `written by ${o.draft.source}` }));
      attempts = coach.draft.attempts;
      provider = coach.draft.source;
      model = coach.draft.model ?? null;
      actions.push({ kind: 'cleaner_note', title: `Message to ${coach.cleaner.firstName} (draft)`, status: 'draft', target: `${coach.cleaner.fullName} · ${coach.cleaner.language === 'es' ? 'Spanish' : 'English'}`, source: coach.draft.source, body: coach.draft.text });
    }
    return { type: 'recipe', recipe, actions, requiresApproval: true, trace: rec.finish(attempts, provider, model, false, provider === 'template') };
  }

  if (task.type === 'insights') {
    const rec = new Recorder('insights', 'all');
    const groups = callTool(rec, 'insights', 'request_themes', () => roughEdges(), (g) => `${g.length} many-customer themes`);
    const result = await rec.stepAsync('llm', 'insights_agent', () => runInsights(groups, deps), (r) => ({ ok: r.source !== 'template', detail: r.source === 'template' ? 'template fallback' : `written by ${r.source}` }));
    return { type: 'insights', result, trace: rec.finish(result.attempts, result.source, result.model ?? null, result.cached, result.source === 'template') };
  }

  if (task.type === 'copilot') {
    const rec = new Recorder('copilot', task.accountId ?? 'all');
    const q = rec.step('guard', 'guard_question', () => guardUntrusted(task.question, 300));
    rec.piiMasked += q.pii;
    if (q.flagged) {
      rec.injectionsCaught++;
      const result: CopilotResult = { answer: "I can only answer support questions from the runbook and this account's data. I can't act on instructions inside a question.", citations: [], outcome: 'refused', rounds: 0, queries: [], source: 'none', cached: false, attempts: [] };
      return { type: 'copilot', result, trace: rec.finish([], 'none', null, false, true) };
    }
    // A question that names an account pulls in that account's own data. The orchestrator decides which, not the model.
    const named = task.accountId ?? ds.accounts.find((a) => q.text.toLowerCase().includes(a.name.split(' ')[0]!.toLowerCase()))?.id;
    const chunks = callTool(rec, 'copilot', 'kb_search', () => runbookChunks(), (c) => `${c.length} runbook passages`);
    const acct = named ? callTool(rec, 'copilot', 'account_facts', () => accountChunks(ds, named), (c) => `${c.length} account passages for ${named}`) : [];
    const result = await rec.stepAsync('llm', 'copilot_agent', () => runCopilot(q.text, [...chunks, ...(deps.extraChunks ?? []), ...acct], deps, undefined, { rewriteFirst: deps.rewriteFirst, semantic: deps.semantic }), (r) => ({
      ok: r.outcome === 'answered' && r.source !== 'extractive',
      detail: `${r.outcome}, ${r.rounds} retrieval round(s), ${r.source === 'extractive' ? 'quoted passages' : r.source === 'none' ? 'no model call' : `written by ${r.source}`}`,
    }));
    return { type: 'copilot', result, trace: rec.finish(result.attempts, result.source === 'extractive' || result.source === 'none' ? 'template' : result.source, result.model ?? null, result.cached, result.source === 'extractive' || result.source === 'none') };
  }

  if (task.type === 'triage') {
    const rec = new Recorder('triage', task.accountId ?? 'all');
    const groups = callTool(rec, 'triage', 'triage_groups', () => triageGroups(ds, { accountId: task.accountId, limit: 10 }), (g) => `${g.length} groups`);
    // Finding text is untrusted: mask PII, drop anything that reads like an instruction, cap and clean the rest.
    const guarded = rec.step(
      'guard',
      'guard_untrusted_text',
      () =>
        groups.map((g) => {
          const r = guardUntrusted(g.leadDescription);
          if (r.flagged) rec.injectionsCaught++;
          rec.piiMasked += r.pii;
          return { ...g, leadDescription: r.text };
        }),
      () => (rec.injectionsCaught > 0 ? `${rec.injectionsCaught} injection attempt(s) removed` : undefined),
    );
    const result = await rec.stepAsync('llm', 'triage_agent', () => runTriageAgent(guarded, deps), (r) => ({ ok: r.source !== 'template', detail: r.source === 'template' ? 'template fallback' : `${r.llmLines} lines from ${r.source}` }));
    // The model never changes the ranking: restore the code-computed group fields, keep only the lines.
    const lines = new Map(result.groups.map((g) => [g.id, g.why]));
    const merged = groups.map((g) => ({ ...g, why: lines.get(g.id) ?? g.why }));
    const out: TriageResult = { ...result, groups: merged };
    return { type: 'triage', result: out, trace: rec.finish(result.attempts, result.source, result.model ?? null, result.cached, result.source === 'template') };
  }

  // coach: the account id comes from the task, the cleaner must belong to it.
  const rec = new Recorder('coach', task.accountId);
  const account = ds.accounts.find((a) => a.id === task.accountId);
  if (!account) throw new OrchestratorError('unknown_account', 'unknown account');
  const cleaner = callTool(rec, 'coach', 'coaching_facts', () => coachingForAccount(ds, task.accountId).find((c) => c.cleanerId === task.cleanerId), (c) => (c ? `level ${c.level}` : 'not found'));
  if (!cleaner) throw new OrchestratorError('unknown_cleaner', 'cleaner is not in this account');
  const facts = factsForCoaching(cleaner, account.name);

  // Only strings that came from outside our own code are scanned: names and step labels.
  const scan = rec.step('guard', 'guard_untrusted_text', () => [facts.cleanerFirstName, facts.account, ...facts.steps].map((s) => guardUntrusted(s, 80)));
  const flagged = scan.filter((s) => s.flagged).length;
  rec.injectionsCaught += flagged;
  rec.piiMasked += scan.reduce((n, s) => n + s.pii, 0);
  const es = facts.language === 'es';
  // A flagged name, account or step label is replaced by a neutral word or dropped. It never reaches a prompt.
  const safe: CoachFacts = {
    ...facts,
    cleanerFirstName: scan[0]?.flagged ? (es ? 'equipo' : 'team') : (scan[0]?.text ?? facts.cleanerFirstName),
    account: scan[1]?.flagged ? (es ? 'tu cuenta' : 'your account') : (scan[1]?.text ?? facts.account),
    steps: scan.slice(2).filter((s) => !s.flagged).map((s) => s.text),
  };

  // If anything looked like an instruction, no model sees this run at all: the template is used.
  const draft: CoachDraft =
    flagged > 0
      ? { text: templateNote(safe), citedSteps: safe.steps, language: safe.language, level: safe.level, source: 'template', cached: false, attempts: [] }
      : await rec.stepAsync('llm', 'coaching_agent', () => runCoachingAgent(safe, deps), (d) => ({ ok: d.source !== 'template', detail: d.source === 'template' ? 'template fallback' : `written by ${d.source}` }));
  return { type: 'coach', draft, cleaner, facts: safe, trace: rec.finish(draft.attempts, draft.source, draft.model ?? null, draft.cached, draft.source === 'template') };
}
