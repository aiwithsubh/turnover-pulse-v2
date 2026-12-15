/**
 * Triage evals. Ranking and grouping are plain code, so these run on every CI build with no keys.
 *
 * The labels below were written by hand BEFORE looking at the scorer's output: a human order for nine groups,
 * and a set of finding pairs labelled "same issue" or "different issue". The thresholds are the gate.
 * If a change to the priority weights moves these numbers, the change has to justify it.
 */
import { describe, expect, it } from 'vitest';
import { triageGroups } from '../../src/lib/triage';
import type { Dataset, Finding } from '../../src/lib/types';
import { tinyDataset } from '../unit/fixtures';

export const THRESHOLDS = { kendallTau: 0.7, top3Overlap: 2 / 3, groupPrecision: 1, groupRecall: 1 } as const;

function mk(id: string, over: Partial<Finding>): Finding {
  return {
    id,
    inspectionId: 'i',
    accountId: 'acc',
    propertyId: 'p1',
    description: 'd',
    room: 'Kitchen',
    severity: 'MODERATE',
    category: 'damage',
    comparison: 'new',
    evidence: { before: [], after: [] },
    video_timestamp_seconds: 5,
    detectedDaysAgo: 3,
    actioned: false,
    status: 'new',
    claimable: true,
    estimatedCost: 500,
    ...over,
  };
}

function withFindings(findings: Finding[], homes = 12): Dataset {
  const base = tinyDataset();
  return {
    ...base,
    properties: Array.from({ length: homes }, (_, i) => ({ id: `p${i + 1}`, accountId: 'acc', name: `Home ${i + 1}`, baselineCount: 1 })),
    findings,
  };
}

/** Kendall tau-a between two orderings of the same items. */
function kendall(a: string[], b: string[]): number {
  const pos = new Map(b.map((x, i) => [x, i]));
  let conc = 0;
  let disc = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = i + 1; j < a.length; j++) {
      const d = (pos.get(a[i]!) ?? 0) - (pos.get(a[j]!) ?? 0);
      if (d < 0) conc++;
      else disc++;
    }
  }
  return (conc - disc) / ((a.length * (a.length - 1)) / 2);
}

describe('ranking agreement with a human order', () => {
  // One finding per home so nothing groups, except I (four repeats in one room).
  const cases: { key: string; f: Partial<Finding>; home: string }[] = [
    { key: 'A', home: 'p1', f: { severity: 'MAJOR', estimatedCost: 2400, detectedDaysAgo: 12 } }, // big, window closing in 2 days
    { key: 'B', home: 'p2', f: { severity: 'MAJOR', estimatedCost: 2000, detectedDaysAgo: 3 } }, // big, plenty of time
    { key: 'C', home: 'p3', f: { severity: 'MODERATE', estimatedCost: 900, detectedDaysAgo: 12 } }, // medium, closing
    { key: 'D', home: 'p4', f: { severity: 'MODERATE', estimatedCost: 1100, detectedDaysAgo: 2 } }, // medium, fresh
    { key: 'E', home: 'p5', f: { severity: 'MINOR', estimatedCost: 200, detectedDaysAgo: 13 } }, // cheap, closing tomorrow
    { key: 'F', home: 'p6', f: { severity: 'MODERATE', category: 'cleaning', estimatedCost: 70, detectedDaysAgo: 1, claimable: false } },
    { key: 'G', home: 'p7', f: { severity: 'MINOR', category: 'lost_item', estimatedCost: 60, detectedDaysAgo: 5, claimable: false } },
    { key: 'H', home: 'p8', f: { severity: 'MAJOR', comparison: 'pre_existing', estimatedCost: 2200, detectedDaysAgo: 8, claimable: false } },
  ];
  // Human order, most urgent first (I is four repeats in one room, built below).
  const human = ['A', 'B', 'D', 'C', 'H', 'E', 'I', 'F', 'G'];

  const findings: Finding[] = cases.map((c) => mk(`f_${c.key}`, { propertyId: c.home, room: `Room ${c.key}`, ...c.f }));
  for (let n = 0; n < 4; n++) findings.push(mk(`f_I${n}`, { propertyId: 'p9', room: 'Laundry', category: 'cleaning', severity: 'MINOR', estimatedCost: 60, claimable: false, detectedDaysAgo: 2 + n }));
  const ds = withFindings(findings);
  const groups = triageGroups(ds);
  const keyOf = (g: (typeof groups)[number]) => (g.propertyId === 'p9' ? 'I' : g.leadFindingId.replace('f_', ''));
  const ours = groups.map(keyOf);

  it('produced one group per case, with the four repeats collapsed into one', () => {
    expect(ours.sort()).toEqual([...human].sort());
    expect(groups.find((g) => g.propertyId === 'p9')?.count).toBe(4);
  });

  it(`Kendall tau against the human order is at least ${THRESHOLDS.kendallTau}`, () => {
    const tau = kendall(groups.map(keyOf), human);
    console.info(`[eval] triage ranking: Kendall tau = ${tau.toFixed(3)} (threshold ${THRESHOLDS.kendallTau}); ours = ${groups.map(keyOf).join(' ')}; human = ${human.join(' ')}`);
    expect(tau).toBeGreaterThanOrEqual(THRESHOLDS.kendallTau);
  });

  it('puts at least two of the human top three in our top three', () => {
    const top = new Set(groups.slice(0, 3).map(keyOf));
    const hit = human.slice(0, 3).filter((k) => top.has(k)).length / 3;
    console.info(`[eval] triage top-3 overlap = ${(hit * 100).toFixed(0)}%`);
    expect(hit).toBeGreaterThanOrEqual(THRESHOLDS.top3Overlap);
  });
});

describe('grouping precision and recall against labelled pairs', () => {
  // truth = the issue each finding belongs to, as a person would say it.
  const labelled: { id: string; truth: string; f: Partial<Finding> }[] = [
    { id: 'a1', truth: 'bath-leak-home1', f: { propertyId: 'p1', room: 'Bathroom', severity: 'MINOR' } },
    { id: 'a2', truth: 'bath-leak-home1', f: { propertyId: 'p1', room: 'Bathroom', severity: 'MODERATE', detectedDaysAgo: 6 } }, // same issue, different severity and day
    { id: 'a3', truth: 'bath-leak-home1', f: { propertyId: 'p1', room: 'Bathroom', severity: 'MINOR', detectedDaysAgo: 10 } },
    { id: 'b1', truth: 'kitchen-stain-home1', f: { propertyId: 'p1', room: 'Kitchen' } }, // same home, different room
    { id: 'c1', truth: 'bath-cleaning-home1', f: { propertyId: 'p1', room: 'Bathroom', category: 'cleaning', claimable: false } }, // same room, different category
    { id: 'd1', truth: 'bath-leak-home2', f: { propertyId: 'p2', room: 'Bathroom' } }, // same room name, different home
    { id: 'e1', truth: 'patio-home3', f: { propertyId: 'p3', room: 'Patio' } },
    { id: 'e2', truth: 'patio-home3', f: { propertyId: 'p3', room: 'Patio', detectedDaysAgo: 8 } },
  ];
  const ds = withFindings(labelled.map((l) => mk(l.id, l.f)));
  const groups = triageGroups(ds);
  const predicted = new Map<string, string>();
  for (const g of groups) for (const id of g.findingIds) predicted.set(id, g.id);
  const truth = new Map(labelled.map((l) => [l.id, l.truth]));

  const pairs: [string, string][] = [];
  for (let i = 0; i < labelled.length; i++) for (let j = i + 1; j < labelled.length; j++) pairs.push([labelled[i]!.id, labelled[j]!.id]);
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const [x, y] of pairs) {
    const same = truth.get(x) === truth.get(y);
    const grouped = predicted.get(x) === predicted.get(y);
    if (same && grouped) tp++;
    else if (!same && grouped) fp++;
    else if (same && !grouped) fn++;
  }
  const precision = tp / Math.max(1, tp + fp);
  const recall = tp / Math.max(1, tp + fn);

  it(`pairwise precision is ${THRESHOLDS.groupPrecision * 100}% and recall is ${THRESHOLDS.groupRecall * 100}%`, () => {
    console.info(`[eval] triage grouping: precision ${(precision * 100).toFixed(0)}%, recall ${(recall * 100).toFixed(0)}% over ${pairs.length} pairs (tp ${tp}, fp ${fp}, fn ${fn})`);
    expect(precision).toBeGreaterThanOrEqual(THRESHOLDS.groupPrecision);
    expect(recall).toBeGreaterThanOrEqual(THRESHOLDS.groupRecall);
  });
});
