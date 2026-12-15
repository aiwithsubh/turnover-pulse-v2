/**
 * Cleaner coaching analysis. Plain code: who needs a nudge, why, how firm the note should be, and whether
 * a failure is behaviour (goes to the property manager) or product (goes to the Rough Edges Report).
 * The Coaching Agent only writes the words; every number and step name it may use comes from here.
 */
import { buildChecklist } from './generator';
import { indexOf, safeRatio } from './score';
import type { Dataset, FailureReason, Language } from './types';

export const COACH = {
  windowDays: 30,
  /** An inspection counts as a checklist problem at this many missed steps (one or two misses is normal noise). */
  minMissedSteps: 3,
  /** A cleaner needs coaching at 2+ too-short recordings, or 3+ inspections with missed checklist steps. */
  minTooShort: 2,
  minMissedInspections: 3,
  /** Behaviour events (too-short recordings + inspections with missed steps) in the window set the tone. */
  firmFrom: 4,
  directFrom: 7,
  maxStepsCited: 3,
} as const;

export type Level = 'polite' | 'firm' | 'direct';
export type FailureKind = 'behaviour' | 'product';

/** "Too short" is a recording habit. Everything else is the pipeline failing, whatever the cleaner did. */
export function classifyFailure(reason: FailureReason | undefined): FailureKind {
  return reason === 'inspection too short' ? 'behaviour' : 'product';
}

export function levelFor(behaviourEvents: number): Level {
  if (behaviourEvents >= COACH.directFrom) return 'direct';
  if (behaviourEvents >= COACH.firmFrom) return 'firm';
  return 'polite';
}

export interface CleanerCoaching {
  cleanerId: string;
  fullName: string;
  /** First name only. This is the only part of a name that ever reaches a prompt. */
  firstName: string;
  language: Language;
  turnovers: number;
  inspections: number;
  /** Turnovers in the window with no inspection at all (coverage gap). */
  uncovered: number;
  tooShort: number;
  productFailures: number;
  /** 1 minus failed share of inspections; 1 when there were none. */
  recordingSuccess: number;
  inspectionsWithMisses: number;
  /** Most-missed checklist steps, exactly as named on the account's checklist. */
  missedSteps: { name: string; count: number }[];
  /** Homes where the too-short recordings happened. */
  homes: string[];
  behaviourEvents: number;
  level: Level;
  needsCoaching: boolean;
}

export function coachingForAccount(ds: Dataset, accountId: string, days: number = COACH.windowDays): CleanerCoaching[] {
  const idx = indexOf(ds);
  const turnoversWithInspection = new Set<string>();
  const inspections = (idx.inspectionsByAccount.get(accountId) ?? []).filter((i) => i.dayAgo < days);
  for (const i of inspections) turnoversWithInspection.add(i.turnoverId);

  const out: CleanerCoaching[] = [];
  for (const c of ds.cleaners) {
    if (c.accountId !== accountId) continue;
    const turnovers = (idx.turnoversByAccount.get(accountId) ?? []).filter((t) => t.cleanerId === c.id && t.dayAgo < days);
    const mine = inspections.filter((i) => i.cleanerId === c.id);
    if (turnovers.length === 0 && mine.length === 0) continue;

    let tooShort = 0;
    let product = 0;
    let withMisses = 0;
    const steps = new Map<string, number>();
    const homes = new Set<string>();
    for (const i of mine) {
      if (i.status === 'failed') {
        if (classifyFailure(i.failureReason) === 'behaviour') {
          tooShort++;
          const home = idx.propertyById.get(i.propertyId)?.name;
          if (home) homes.add(home);
        } else product++;
      }
      if (i.checklistCounts.missed >= COACH.minMissedSteps) {
        withMisses++;
        for (const item of buildChecklist(i, ds.now).items) if (item.state === 'missed') steps.set(item.name, (steps.get(item.name) ?? 0) + 1);
      }
    }
    const failed = tooShort + product;
    const behaviourEvents = tooShort + withMisses;
    out.push({
      cleanerId: c.id,
      fullName: c.name,
      firstName: c.name.split(' ')[0] ?? c.name,
      language: c.language,
      turnovers: turnovers.length,
      inspections: mine.length,
      uncovered: turnovers.filter((t) => !turnoversWithInspection.has(t.id)).length,
      tooShort,
      productFailures: product,
      recordingSuccess: safeRatio(mine.length - failed, mine.length, 1),
      inspectionsWithMisses: withMisses,
      missedSteps: [...steps.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      homes: [...homes].sort().slice(0, 4),
      behaviourEvents,
      level: levelFor(behaviourEvents),
      needsCoaching: tooShort >= COACH.minTooShort || withMisses >= COACH.minMissedInspections,
    });
  }
  return out.sort((a, b) => Number(b.needsCoaching) - Number(a.needsCoaching) || b.behaviourEvents - a.behaviourEvents || a.fullName.localeCompare(b.fullName));
}
