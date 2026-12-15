import { describe, expect, it } from 'vitest';
import { extractNumbers, validateDraft } from '../../src/lib/validate';

const facts = { account: 'Summit Vacation Co', home: 'Ridgeline Chalet 7', daysLeft: 5, estimatedCost: 1850, deadline: 'Dec 13', claimWindowDays: 14, dayNumber: 9 };
const keys = ['daysLeft', 'estimatedCost', 'home'];
const good = 'Hi Marcus, Summit Vacation Co has an open claim at Ridgeline Chalet 7: day 9 of 14, 5 days left (file by Dec 13). Estimated cost $1,850.';

describe('draft validation (anti-hallucination)', () => {
  it('accepts a grounded reply', () => {
    expect(validateDraft(good, facts, keys)).toEqual({ ok: true });
  });

  it.each([
    ['empty', '   ', 'empty'],
    ['too long', good + ' '.padEnd(1300, 'a'), 'too_long'],
    ['missing account', good.replace('Summit Vacation Co', 'the account'), 'missing_account'],
    ['missing key number', good.replace('5 days left', 'a few days left'), 'missing_key:daysLeft'],
    ['missing key name', good.replace('at Ridgeline Chalet 7', 'at the chalet'), 'missing_key:home'],
    ['invented number', good + ' Most claims pay out 80% of the cost.', 'invented_number:80'],
    ['placeholder', good + ' Best, [Your Name]', 'placeholder'],
    ['curly placeholder', good + ' {{signature}}', 'placeholder'],
    ['markdown fence', '```\n' + good + '\n```', 'markdown'],
    ['refusal', "I'm sorry, I can't help with that. " + good, 'refusal'],
  ])('rejects: %s', (_n, text, reason) => {
    expect(validateDraft(text, facts, keys)).toEqual({ ok: false, reason });
  });

  it('normalises numbers: $1,850.00 equals 1850', () => {
    expect(extractNumbers('$1,850.00 and 3:34')).toEqual(['1850', '3', '34']);
    expect(validateDraft(good.replace('$1,850', '$1,850.00'), facts, keys)).toEqual({ ok: true });
  });

  it('list facts pass when every item is mentioned, in any order', () => {
    const f = { account: 'Lakeside Stays', homeList: 'Birch Point 4, Heron Bay 11', cleanerFailures: 7 };
    expect(validateDraft('Lakeside Stays: Heron Bay 11 and Birch Point 4 had 7 short recordings.', f, ['homeList', 'cleanerFailures']).ok).toBe(true);
    expect(validateDraft('Lakeside Stays: Heron Bay 11 had 7 short recordings.', f, ['homeList', 'cleanerFailures']).ok).toBe(false);
  });
});
