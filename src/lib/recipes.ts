/**
 * Integration recipes: event -> condition -> actions. They are plain code. The orchestrator runs them and re-checks the condition
 * itself, so the browser cannot ask for a recipe on a subject that does not match. Every action is a DRY RUN or a DRAFT that a person
 * must approve. Nothing is written to a PMS and nothing is sent.
 */
import { COACH } from './coaching';
import { claimSummary } from './claim';
import { claimDaysLeft } from './triage';
import type { Dataset, Finding, Inspection } from './types';

export type RecipeId = 'finding_critical' | 'step_missed' | 'claim_closing';

export interface Recipe {
  id: RecipeId;
  event: string;
  /** The condition in words, shown next to the recipe. */
  when: string;
  /** The actions in words. */
  does: string[];
  subject: 'finding' | 'inspection';
}

export const RECIPES: Recipe[] = [
  {
    id: 'finding_critical',
    event: 'finding.critical',
    when: 'A new, unactioned damage finding rated MAJOR',
    does: ['Dry-run a PMS work order', 'Draft an owner notification', 'Prepare the claim packet'],
    subject: 'finding',
  },
  {
    id: 'step_missed',
    event: 'checklist.step_missed',
    when: `An inspection in the last 7 days with ${COACH.minMissedSteps} or more missed checklist steps`,
    does: ['Draft a message to the cleaner, citing the missed steps, in their language'],
    subject: 'inspection',
  },
  {
    id: 'claim_closing',
    event: 'claim.window_closing',
    when: 'A claimable finding with 3 or fewer days left in the 14-day window',
    does: ['Prepare the claim packet', 'Draft an email to the ops lead with the deadline'],
    subject: 'finding',
  },
];

export const CLOSING_DAYS = 3;

export function isCritical(f: Finding): boolean {
  return f.severity === 'MAJOR' && f.category === 'damage' && f.comparison === 'new' && f.status === 'new';
}

export function isClosing(f: Finding): boolean {
  const left = claimDaysLeft(f);
  return left !== null && left <= CLOSING_DAYS;
}

export function isMissed(i: Inspection): boolean {
  return i.dayAgo < 7 && i.checklistCounts.missed >= COACH.minMissedSteps;
}

export interface Match {
  recipeId: RecipeId;
  accountId: string;
  subjectId: string;
  label: string;
}

/** Events in an account that would fire a recipe, most valuable or most recent first. */
export function matchRecipes(ds: Dataset, accountId: string, perRecipe = 5): Match[] {
  const out: Match[] = [];
  const prop = (id: string) => ds.properties.find((p) => p.id === id)?.name ?? id;
  const findings = ds.findings.filter((f) => f.accountId === accountId);
  for (const f of findings.filter(isCritical).sort((a, b) => b.estimatedCost - a.estimatedCost).slice(0, perRecipe)) {
    out.push({ recipeId: 'finding_critical', accountId, subjectId: f.id, label: `${prop(f.propertyId)} · ${f.room} · $${f.estimatedCost.toLocaleString('en-US')}` });
  }
  const missed = ds.inspections.filter((i) => i.accountId === accountId && isMissed(i)).sort((a, b) => b.checklistCounts.missed - a.checklistCounts.missed || a.dayAgo - b.dayAgo);
  const seenCleaners = new Set<string>();
  for (const i of missed) {
    if (seenCleaners.has(i.cleanerId)) continue; // one message per cleaner, not one per inspection
    seenCleaners.add(i.cleanerId);
    if (out.filter((m) => m.recipeId === 'step_missed').length >= perRecipe) break;
    const c = ds.cleaners.find((x) => x.id === i.cleanerId);
    out.push({ recipeId: 'step_missed', accountId, subjectId: i.id, label: `${prop(i.propertyId)} · ${i.checklistCounts.missed} steps missed · ${c?.name.split(' ')[0] ?? 'cleaner'}` });
  }
  for (const f of findings.filter(isClosing).sort((a, b) => (claimDaysLeft(a) ?? 99) - (claimDaysLeft(b) ?? 99) || b.estimatedCost - a.estimatedCost).slice(0, perRecipe)) {
    out.push({ recipeId: 'claim_closing', accountId, subjectId: f.id, label: `${prop(f.propertyId)} · ${claimDaysLeft(f)} days left · $${f.estimatedCost.toLocaleString('en-US')}` });
  }
  return out;
}

export interface Action {
  kind: 'pms_task' | 'owner_note' | 'claim_packet' | 'cleaner_note' | 'ops_email';
  title: string;
  /** `dry_run`: the tool returned what it would do and changed nothing. `draft`: text a person must approve. */
  status: 'dry_run' | 'draft';
  body: string;
  /** Who or what would receive it. */
  target: string;
  /** Where the text came from: `template`, a provider name, or `tool`. */
  source: string;
}

function usd(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

export function ownerNote(ds: Dataset, f: Finding): string {
  const home = ds.properties.find((p) => p.id === f.propertyId)?.name ?? f.propertyId;
  return `Hello, during the latest turnover at ${home}, our inspection found damage in the ${f.room.toLowerCase()}: ${f.description.toLowerCase()}. We estimate the repair at ${usd(f.estimatedCost)} and have opened a work order. We will update you once it is scheduled.`;
}

export function opsEmail(ds: Dataset, f: Finding): string {
  const acct = ds.accounts.find((a) => a.id === f.accountId);
  const home = ds.properties.find((p) => p.id === f.propertyId)?.name ?? f.propertyId;
  const left = claimDaysLeft(f) ?? 0;
  const first = acct?.opsLead.name.split(' ')[0] ?? 'there';
  return `Hi ${first}, the damage claim for ${home} closes in ${left} ${left === 1 ? 'day' : 'days'}. The finding is in the ${f.room.toLowerCase()}, estimated at ${usd(f.estimatedCost)}. The evidence packet is ready; please file before the window ends.`;
}

export { claimSummary };
