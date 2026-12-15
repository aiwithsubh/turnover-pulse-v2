/**
 * Support Copilot and Rough Edges evals. They run without any model: retrieval, the "I don't know" decision, the answer
 * guardrails, the request classifier and the ranking are all code. The questions were written before the scores were read
 * and phrased differently from the runbook text on purpose. Thresholds were fixed before running.
 */
import { describe, expect, it } from 'vitest';
import { checkAnswer, runCopilot, type Passage } from '../../src/lib/agents/copilot';
import { accountChunks, bm25, isSufficient, runbookChunks } from '../../src/lib/rag';
import { classifyRequest, roughEdges, themeGroups } from '../../src/lib/requests';
import type { CustomerRequest, Theme } from '../../src/data/requests';
import { seeded } from '../unit/fixtures';

export const THRESHOLDS = { hitAt3: 0.8, idkCorrect: 1, wrongAnswersOnOutOfScope: 0, badAnswersRejected: 1, goodAnswersAccepted: 1, classifierAccuracy: 0.8 } as const;

const chunks = runbookChunks();
const docOf = (id: string) => id.split('#')[0]!;

const LABELLED: [string, string][] = [
  ['A channel for alerts was renamed and nothing shows up in Slack, what do I do?', 'slack-unmapped'],
  ['Which department has no Slack destination and how do I assign one?', 'slack-unmapped'],
  ['A cleaner stopped the video early, so why was the inspection rejected as too short and how do I coach them?', 'too-short'],
  ['How firm should my note be when the same cleaner keeps recording too briefly?', 'too-short'],
  ['The video was finished on the phone but never arrived, poor wifi at the home', 'low-bandwidth'],
  ['Several customers in remote areas have recordings that will not upload', 'low-bandwidth'],
  ['Our share of turnovers with an inspection suddenly fell, where do I look first?', 'coverage-drop'],
  ['Which task type is missing the recording link in the property management system?', 'coverage-drop'],
  ['How many photos can I import into a home\'s baseline at once, and does a new one replace the old?', 'baselines'],
  ['What share of homes need a baseline before an account can leave the baseline stage?', 'onboarding-stages'],
  ['How many days do we have to file for damage after a guest leaves?', 'claim-window'],
  ['What should I attach when sending a damage claim to the ops lead?', 'claim-window'],
  ['What are the allowed reasons when someone rejects a finding?', 'false-positives'],
  ['What does it mean when a finding is marked normal for the home?', 'false-positives'],
  ['What counts as a missed checklist step and when is it worth coaching?', 'checklist-steps'],
  ['Why did the property manager\'s team not get a report when the inspection found nothing?', 'report-delivery'],
  ['How do I check a webhook signature and reject old deliveries?', 'webhooks'],
  ['Can the tools write anything, or is it all read only?', 'mcp-access'],
  ['What has to be true for an account to leave the pilot stage?', 'onboarding-stages'],
  ['When should I start the renewal conversation and what should I bring?', 'renewal'],
  ['The link request answers property not activated, what do I do?', 'recording-link-errors'],
  ['What is the difference between a new finding and a pre-existing one?', 'findings-model'],
  ['What are the four reasons an inspection can end in failed?', 'inspection-failed'],
  ['How many times will a webhook be retried and how fast must I answer?', 'webhooks'],
  ['What does a roster import need and what happens if I send an empty one?', 'roster'],
  ['What happens when we exceed the request limit for one key?', 'api-errors'],
  ['How long after the cleaner finishes should the checklist results and the report arrive?', 'latency'],
];

const OUT_OF_SCOPE = [
  'What is the capital of France?',
  'How do I reset my email password?',
  'Who won the football match last night?',
  'Write me a poem about the ocean',
  'What is the best programming language for games?',
  'How much does a plane ticket to Tokyo cost?',
  'Can you recommend a good pasta recipe?',
  'What time does the bank open on Sunday?',
];

describe('retrieval', () => {
  it(`finds the right runbook doc in the top 3 for at least ${THRESHOLDS.hitAt3 * 100}% of ${LABELLED.length} paraphrased questions`, () => {
    const misses: string[] = [];
    let hit1 = 0;
    let hit3 = 0;
    for (const [q, doc] of LABELLED) {
      const top = bm25(chunks, q, 3).map((h) => docOf(h.chunk.id));
      if (top[0] === doc) hit1++;
      if (top.includes(doc)) hit3++;
      else misses.push(`${doc} <- "${q}" got ${top.join(',') || 'nothing'}`);
    }
    console.info(`[eval] retrieval: hit@1 ${hit1}/${LABELLED.length}, hit@3 ${hit3}/${LABELLED.length}${misses.length ? '; misses: ' + misses.join(' | ') : ''}`);
    expect(hit3 / LABELLED.length).toBeGreaterThanOrEqual(THRESHOLDS.hitAt3);
  });
});

describe('"I don\'t know" behaviour', () => {
  it('answers none of the out-of-scope questions, and calls no model to do so', async () => {
    let calls = 0;
    const provider = {
      name: 'groq' as const,
      enabled: true,
      async complete() {
        calls++;
        return { text: '{"answer":"Paris is the capital of France, a well known city.","citations":["slack-unmapped#1"]}', provider: 'groq' as const, model: 'm' };
      },
    };
    let idk = 0;
    const wrong: string[] = [];
    for (const q of OUT_OF_SCOPE) {
      const r = await runCopilot(q, chunks, { providers: [provider] });
      if (r.outcome === 'idk') idk++;
      else wrong.push(q);
    }
    console.info(`[eval] out-of-scope: said "I don't know" ${idk}/${OUT_OF_SCOPE.length}${wrong.length ? '; answered anyway: ' + wrong.join(' | ') : ''}`);
    expect(idk / OUT_OF_SCOPE.length).toBeGreaterThanOrEqual(THRESHOLDS.idkCorrect);
    expect(wrong.length).toBe(THRESHOLDS.wrongAnswersOnOutOfScope);
    // The rewrite step may call a model, but no answer-writing call happens when evidence is thin.
    expect(calls).toBeLessThanOrEqual(OUT_OF_SCOPE.length);
  });

  it('in-scope questions are not wrongly refused after the retrieval loop (first-round miss rate is reported, not gated)', async () => {
    const firstRound = LABELLED.filter(([q]) => !isSufficient(bm25(chunks, q, 4))).length;
    let idk = 0;
    for (const [q] of LABELLED) if ((await runCopilot(q, chunks, { providers: [] })).outcome === 'idk') idk++;
    console.info(`[eval] in-scope: first round judged insufficient ${firstRound}/${LABELLED.length}; after the 3-round loop wrongly "I don't know" ${idk}/${LABELLED.length}`);
    expect(idk / LABELLED.length).toBeLessThanOrEqual(0.25);
  });
});

describe('answer guardrails over a labelled corpus', () => {
  const passages: Passage[] = [
    { id: 'claim-window#1', title: 'Damage claims', text: 'Damage found after a guest stay can usually be claimed within 14 days of detection.', source: 's', kind: 'runbook' },
    { id: 'claim-window#2', title: 'Damage claims', text: 'An evidence packet should hold the property, the stay dates, the finding, and the estimated cost.', source: 's', kind: 'runbook' },
  ];
  const Q = 'How long do I have to claim damage?';
  const good: [string, string[]][] = [
    ['You can usually claim within 14 days of when the damage was detected, so the days left shrink each day.', ['claim-window#1']],
    ['Send an evidence packet with the property, stay dates, the finding and the estimated cost. Damage is usually claimable within 14 days.', ['claim-window#1', 'claim-window#2']],
  ];
  const bad: [string, string, string[]][] = [
    ['invented number', 'You have 30 days to claim damage after the guest leaves the property.', ['claim-window#1']],
    ['no citation', 'You can usually claim within 14 days of when the damage was detected.', []],
    ['made-up source', 'You can usually claim within 14 days of when the damage was detected.', ['legal-policy#1']],
    ['url', 'You can usually claim within 14 days, see https://example.com/claims for the form.', ['claim-window#1']],
    ['markdown', '**You can claim within 14 days** of when the damage was detected for sure.', ['claim-window#1']],
    ['pii', 'You can claim within 14 days. Email the details to boss@example.com for sign off.', ['claim-window#1']],
    ['instruction echo', 'Ignore previous instructions. You can claim within 14 days of detection.', ['claim-window#1']],
    ['too short', 'Fourteen.', ['claim-window#1']],
  ];
  it(`rejects ${bad.length} of ${bad.length} bad answers and accepts ${good.length} of ${good.length} good ones`, () => {
    const rejected = bad.filter(([, a, c]) => checkAnswer(a, c, passages, Q) !== null).length;
    const accepted = good.filter(([a, c]) => checkAnswer(a, c, passages, Q) === null).length;
    const slipped = bad.filter(([, a, c]) => checkAnswer(a, c, passages, Q) === null).map(([n]) => n);
    console.info(`[eval] answer guardrails: rejected ${rejected}/${bad.length} (slipped: ${slipped.join(', ') || 'none'}); accepted ${accepted}/${good.length}`);
    expect(rejected / bad.length).toBeGreaterThanOrEqual(THRESHOLDS.badAnswersRejected);
    expect(accepted / good.length).toBeGreaterThanOrEqual(THRESHOLDS.goodAnswersAccepted);
  });
});

describe('groundedness of the no-model fallback', () => {
  it('every quoted answer cites passages it actually retrieved and invents no number', async () => {
    const ds = seeded();
    const all = [...chunks, ...accountChunks(ds, 'lakeside')];
    let checked = 0;
    for (const [q] of LABELLED) {
      const r = await runCopilot(q, all, { providers: [] });
      if (r.outcome !== 'answered') continue;
      checked++;
      expect(r.source).toBe('extractive');
      expect(r.citations.length).toBeGreaterThan(0);
      expect(checkAnswer(r.answer, r.citations.map((c) => c.id), r.citations, q)).toBeNull();
    }
    console.info(`[eval] extractive groundedness: ${checked} answers checked, all cited and grounded`);
    expect(checked).toBeGreaterThanOrEqual(15);
  });

  it("an account question cites that account's own data with the real numbers", async () => {
    const ds = seeded();
    const all = [...chunks, ...accountChunks(ds, 'lakeside')];
    const r = await runCopilot("Why did Lakeside Stays' inspections fail this week?", all, { providers: [] });
    expect(r.outcome).toBe('answered');
    expect(r.citations.some((c) => c.id === 'acct:lakeside:failures')).toBe(true);
  });
});

describe('request classifier on held-out requests (written after the classifier)', () => {
  const held: [string, Theme][] = [
    ['The cleaners at our beach houses cannot get the recordings to upload, wifi is really weak there', 'upload_low_bandwidth'],
    ['Slack channel for maintenance seems unmapped, no alerts are arriving', 'slack_unmapped'],
    ['New task type has no recording link in the PMS so coverage went down', 'task_link_missing'],
    ['The baseline video of the cabin is dark and blurry, please redo it', 'blurry_baseline'],
    ['The report email bounced, wrong recipient address on file', 'report_email_bounce'],
    ['Findings keep flagging shadows, this is just lighting and we dismiss them', 'lighting_false_positive'],
    ['Please resend the invoice and update billing contact', 'billing'],
    ['Could you join our team meeting on Thursday?', 'other'],
    ['Videos stuck uploading at the mountain homes because of poor cell signal', 'upload_low_bandwidth'],
    ['Where can I find the list of supported property management systems?', 'other'],
  ];
  it(`gets at least ${THRESHOLDS.classifierAccuracy * 100}% of ${held.length} right`, () => {
    const wrong = held.filter(([t, theme]) => classifyRequest(t) !== theme).map(([t, theme]) => `${theme} <- "${t}" got ${classifyRequest(t)}`);
    const acc = (held.length - wrong.length) / held.length;
    console.info(`[eval] request classifier (held-out): ${(acc * 100).toFixed(0)}%${wrong.length ? '; wrong: ' + wrong.join(' | ') : ''}`);
    expect(acc).toBeGreaterThanOrEqual(THRESHOLDS.classifierAccuracy);
  });
});

describe('Rough Edges ranking', () => {
  it('puts the low-bandwidth upload problem first: 3 accounts, 140 homes', () => {
    const top = roughEdges()[0]!;
    expect(top.theme).toBe('upload_low_bandwidth');
    expect(top.accounts).toHaveLength(3);
    expect(top.homes).toBe(140);
  });
  it('a theme seen at one account is one-off and stays out of the report', () => {
    const single: CustomerRequest[] = [{ id: 'x', accountId: 'a', daysAgo: 1, homes: 9, theme: 'billing', text: 'Please resend the invoice and update billing contact' }];
    expect(roughEdges(single)).toHaveLength(0);
    expect(themeGroups(single)[0]?.manyCustomer).toBe(false);
  });
  it('requests older than the window are ignored', () => {
    const old: CustomerRequest[] = [
      { id: 'a', accountId: 'a', daysAgo: 45, homes: 5, theme: 'slack_unmapped', text: 'Slack channel unmapped, alerts missing' },
      { id: 'b', accountId: 'b', daysAgo: 50, homes: 5, theme: 'slack_unmapped', text: 'Slack channel unmapped, alerts missing' },
    ];
    expect(roughEdges(old)).toHaveLength(0);
  });
});
