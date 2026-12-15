import { generateDataset } from '../../src/lib/generator';
import type { Account, Dataset } from '../../src/lib/types';

export const FIXED_NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

export function seeded(): Dataset {
  return generateDataset(20261208, FIXED_NOW);
}

/** A minimal hand-built dataset for edge cases. */
export function tinyDataset(partial: Partial<Dataset> = {}): Dataset {
  const account: Account = {
    id: 'acc',
    name: 'Tiny Homes Co',
    pms: 'OwnerRez',
    tier: 'Photos',
    homeCount: 2,
    connectedDaysAgo: 100,
    renewalInDays: 200,
    rolloutStage: 'expand',
    opsLead: { name: 'Sam Doe', email: 'sam@tiny.example' },
  };
  return {
    seed: 1,
    now: FIXED_NOW,
    accounts: [account],
    properties: [
      { id: 'p1', accountId: 'acc', name: 'Home One', baselineCount: 1 },
      { id: 'p2', accountId: 'acc', name: 'Home Two', baselineCount: 1 },
    ],
    cleaners: [{ id: 'c1', accountId: 'acc', name: 'Pat Lee', language: 'en' }],
    reservations: [],
    turnovers: [],
    inspections: [],
    findings: [],
    ...partial,
  };
}
