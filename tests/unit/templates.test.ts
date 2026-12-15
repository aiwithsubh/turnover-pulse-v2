import { describe, expect, it } from 'vitest';
import { allAlerts, draftFactsFor } from '../../src/lib/alerts';
import { renderedToText, renderTemplate, MissingFactError, type Tone } from '../../src/lib/templates';
import type { Language } from '../../src/lib/types';
import { seeded } from './fixtures';

const BAD = /undefined|null|NaN|\{\{|\}\}|\$\{|\[object/;

describe('template engine', () => {
  const alerts = allAlerts(seeded());

  it('covers all five alert types in the seed', () => {
    expect(new Set(alerts.map((a) => a.type)).size).toBe(5);
  });

  for (const tone of ['friendly', 'direct'] as Tone[]) {
    for (const lang of ['en', 'es'] as Language[]) {
      it(`renders every alert, every recipient: ${tone} / ${lang}`, () => {
        for (const a of alerts) {
          if (lang === 'es' && a.type !== 'recording_failures') continue;
          a.recipients.forEach((_r, i) => {
            const text = renderedToText(renderTemplate(a.type, draftFactsFor(a, i), tone, lang));
            expect(text.length).toBeGreaterThan(80);
            expect(text).not.toMatch(BAD);
            expect(text).toContain(String(a.facts.account));
          });
        }
      });
    }
  }

  it('Spanish coaching note is actually Spanish', () => {
    const a = alerts.find((x) => x.type === 'recording_failures');
    if (!a) throw new Error('missing');
    const text = renderedToText(renderTemplate(a.type, draftFactsFor(a, 0), 'friendly', 'es'));
    expect(text).toMatch(/^Hola /);
    expect(text).toContain('inspección demasiado corta');
  });

  it('fills real numbers (claim: $1,850 and 5 days left)', () => {
    const a = alerts.find((x) => x.type === 'claim_clock');
    if (!a) throw new Error('missing');
    const text = renderedToText(renderTemplate(a.type, draftFactsFor(a), 'friendly', 'en'));
    expect(text).toContain('$1,850');
    expect(text).toContain('5 days left');
    expect(text).toContain('day 9 of the 14-day');
  });

  it('throws loudly (in tests) rather than printing "undefined" when a fact is missing', () => {
    expect(() => renderTemplate('stalled_onboarding', { account: 'X' }, 'friendly', 'en')).toThrow(MissingFactError);
  });
});
