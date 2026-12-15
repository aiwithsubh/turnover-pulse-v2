import { hashString, makeRng, type Rng } from './prng';
import type {
  Account,
  Checklist,
  ChecklistCounts,
  ChecklistItem,
  ChecklistItemState,
  Cleaner,
  Dataset,
  FailureReason,
  DismissReason,
  Finding,
  FindingCategory,
  FindingStatus,
  FindingSeverity,
  Inspection,
  Property,
  Reservation,
  Turnover,
} from './types';

export const DEFAULT_SEED = 20261208;
export const DAY_MS = 86_400_000;
export const HISTORY_DAYS = 30;
export const NEW_TASK_TYPE = 'Same-day flip';
export const STANDARD_TASK_TYPE = 'Standard turnover';

/** Per-account behaviour knobs. These are what make each account "healthy" or "at risk". */
interface Profile {
  coverage: number; // probability a turnover gets an inspection
  baseFailRate: number; // failure probability outside planted patterns
  checklistRate: number; // probability a checklist item is verified
  findingRate: number; // findings per completed inspection
  actionRate: number; // probability a finding becomes a work order
  baselinedHomes?: number; // homes with a baseline (default: all)
  /** Optional overrides for the last 14 days (an account that is slipping). */
  recent?: { baseFailRate: number; checklistRate: number };
}

const ACCOUNTS: (Account & { profile: Profile })[] = [
  {
    id: 'lakeside',
    name: 'Lakeside Stays',
    pms: 'Guesty',
    tier: 'Operations',
    homeCount: 140,
    connectedDaysAgo: 214,
    renewalInDays: 58,
    rolloutStage: 'expand',
    opsLead: { name: 'Dana Whitfield', email: 'dana@lakeside-stays.example' },
    profile: {
      coverage: 0.92,
      baseFailRate: 0.05,
      checklistRate: 0.76,
      findingRate: 0.12,
      actionRate: 0.28,
      recent: { baseFailRate: 0.24, checklistRate: 0.4 },
    },
  },
  {
    id: 'summit',
    name: 'Summit Vacation Co',
    pms: 'Breezeway',
    tier: 'Operations',
    homeCount: 310,
    connectedDaysAgo: 402,
    renewalInDays: 241,
    rolloutStage: 'expand',
    opsLead: { name: 'Marcus Reyes', email: 'marcus@summitvacation.example' },
    profile: { coverage: 0.96, baseFailRate: 0.025, checklistRate: 0.92, findingRate: 0.1, actionRate: 0.9 },
  },
  {
    id: 'gulf',
    name: 'Gulf Shore Rentals',
    pms: 'Hostaway',
    tier: 'Photos',
    homeCount: 85,
    connectedDaysAgo: 6,
    renewalInDays: 359,
    rolloutStage: 'baseline',
    opsLead: { name: 'Priya Natarajan', email: 'priya@gulfshorerentals.example' },
    profile: { coverage: 0.9, baseFailRate: 0.03, checklistRate: 0.86, findingRate: 0.1, actionRate: 0.6, baselinedHomes: 12 },
  },
  {
    id: 'pine',
    name: 'Pine & Harbor',
    pms: 'Hospitable',
    tier: 'Photos',
    homeCount: 60,
    connectedDaysAgo: 183,
    renewalInDays: 97,
    rolloutStage: 'expand',
    opsLead: { name: 'Elena Brooks', email: 'elena@pineandharbor.example' },
    profile: { coverage: 0.95, baseFailRate: 0.02, checklistRate: 0.95, findingRate: 0.14, actionRate: 0.92 },
  },
  {
    id: 'redwood',
    name: 'Redwood Ridge Rentals',
    pms: 'OwnerRez',
    tier: 'Operations',
    homeCount: 120,
    connectedDaysAgo: 150,
    renewalInDays: 33,
    rolloutStage: 'expand',
    opsLead: { name: 'Tomas Eriksen', email: 'tomas@redwoodridge.example' },
    profile: { coverage: 0.88, baseFailRate: 0.07, checklistRate: 0.8, findingRate: 0.11, actionRate: 0.55 },
  },
  {
    id: 'desert',
    name: 'Desert Sky Stays',
    pms: 'Boom',
    tier: 'Photos',
    homeCount: 45,
    connectedDaysAgo: 21,
    renewalInDays: 330,
    rolloutStage: 'pilot',
    opsLead: { name: 'Camila Duarte', email: 'camila@desertskystays.example' },
    profile: { coverage: 0.93, baseFailRate: 0.04, checklistRate: 0.88, findingRate: 0.12, actionRate: 0.7 },
  },
];

const HOME_WORDS: Record<string, string[]> = {
  lakeside: ['Birch Point', 'Heron Bay', 'Lakeview Loft', 'Willow Dock', 'Loon Cove', 'Cedar Shore', 'Maple Landing', 'Otter Creek'],
  summit: ['Ridgeline Chalet', 'Aspen Hollow', 'Snowcap Lodge', 'Granite Peak', 'Elk Meadow', 'Timberline Cabin', 'Powder Run', 'Alpine Rest'],
  gulf: ['Sandpiper', 'Pelican Cove', 'Seagrass Villa', 'Tidewater', 'Coral Key', 'Dune House', 'Saltbox', 'Marina View'],
  redwood: ['Sequoia Cabin', 'Fern Gully', 'Bearclaw Lodge', 'Creekside', 'Hollow Oak', 'Ridge Nest', 'Mistwood', 'Foxglove'],
  desert: ['Mesa Casita', 'Saguaro Villa', 'Cactus Flower', 'Canyon Rim', 'Sunset Adobe', 'Dry Creek', 'Ocotillo', 'Red Rock Retreat'],
  pine: ['Harbor Light', 'Pine Knoll', 'Foghorn Cottage', 'Anchor House', 'Spruce Lane', 'Driftwood', 'Lighthouse Row', 'Mooring'],
};

const CLEANERS_EN = [
  'Jake Turner', 'Ashley Morgan', 'Tyler Brooks', 'Megan Hill', 'Ryan Cooper', 'Kayla Price', 'Brandon Lee', 'Hannah Ward',
  'Chris Bennett', 'Olivia Grant', 'Nate Fisher', 'Sara Collins', 'Derek Shaw', 'Emma Lawson', 'Josh Palmer', 'Lily Carter',
];
const CLEANERS_ES = [
  'María González', 'José Hernández', 'Lucía Ramírez', 'Carlos Mendoza', 'Ana Torres', 'Luis Castillo', 'Sofía Vargas', 'Diego Morales',
  'Gabriela Ruiz', 'Javier Ortiz', 'Valentina Cruz', 'Miguel Flores', 'Carmen Reyes', 'Andrés Navarro', 'Isabel Romero', 'Pablo Jiménez',
];

const GUESTS = [
  'R. Patel', 'J. Kim', 'S. Okafor', 'L. Chen', 'M. Rossi', 'A. Nguyen', 'D. Schmidt', 'K. Johnson', 'T. Alvarez', 'P. Dubois',
  'H. Tanaka', 'E. Walsh', 'N. Haddad', 'C. Silva', 'B. Novak', 'F. Ahmed',
];

export const CHECKLIST_NAMES = [
  'Kitchen: counters wiped',
  'Kitchen: dishwasher emptied',
  'Bathroom: towels replaced',
  'Bathroom: shower glass streak-free',
  'Bedroom: beds made with fresh linen',
  'Living room: cushions arranged',
  'Entry: welcome guide on table',
  'Exterior: trash bins at curb',
] as const;

export const ROOMS = ['Kitchen', 'Living room', 'Primary bedroom', 'Bathroom', 'Guest bedroom', 'Patio', 'Entry'] as const;

const FINDING_TEMPLATES: Record<FindingCategory, { room: (typeof ROOMS)[number]; text: string }[]> = {
  damage: [
    { room: 'Living room', text: 'Water ring stain on wooden side table' },
    { room: 'Kitchen', text: 'Chipped edge on quartz countertop' },
    { room: 'Primary bedroom', text: 'Torn fabric on upholstered headboard' },
    { room: 'Bathroom', text: 'Cracked toilet tank lid' },
    { room: 'Patio', text: 'Broken slat on outdoor lounge chair' },
    { room: 'Entry', text: 'Scuffed and dented wall by the door' },
  ],
  cleaning: [
    { room: 'Kitchen', text: 'Crumbs left inside the toaster oven' },
    { room: 'Bathroom', text: 'Hair visible in shower drain' },
    { room: 'Living room', text: 'Dust on TV console' },
    { room: 'Guest bedroom', text: 'Unmade bed in guest room' },
  ],
  lost_item: [
    { room: 'Primary bedroom', text: 'Phone charger left plugged in by bed' },
    { room: 'Living room', text: 'Child’s jacket on sofa' },
    { room: 'Bathroom', text: 'Toiletry bag left on vanity' },
  ],
};

/** The three Lakeside homes with the planted "inspection too short" problem. */
export const LAKESIDE_PATTERN_HOMES = ['Birch Point 4', 'Heron Bay 11', 'Lakeview Loft 2'];
export const LAKESIDE_PATTERN_CLEANERS = ['María González', 'Jake Turner'];
export const SUMMIT_CLAIM_DAYS_AGO = 9;

/** Give `target` a fixed name; if another home already has it, that home gets a fresh unique name. */
function renameUnique(pool: Property[], target: Property, name: string): void {
  for (const other of pool) {
    if (other !== target && other.name === name) {
      let n = 50;
      const word = name.replace(/ \d+$/, '');
      while (pool.some((p) => p.name === `${word} ${n}`)) n++;
      other.name = `${word} ${n}`;
    }
  }
  target.name = name;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function emptyCounts(): ChecklistCounts {
  return { verified: 0, missed: 0, explained: 0, not_checked: 0, pending: 0 };
}

function checklistCountsFor(rng: Rng, rate: number, failed: boolean): ChecklistCounts {
  const counts = emptyCounts();
  for (let i = 0; i < CHECKLIST_NAMES.length; i++) {
    if (failed) {
      counts.not_checked++;
      continue;
    }
    if (rng.chance(rate)) counts.verified++;
    else if (rng.chance(0.2)) counts.explained++;
    else counts.missed++;
  }
  return counts;
}

/**
 * Deterministically expand checklist counts into items. Items are not stored for every
 * inspection (thousands of them); they are rebuilt from the inspection id when a payload needs them.
 */
export function buildChecklist(inspection: Pick<Inspection, 'id' | 'checklistCounts' | 'status'>, now: number): Checklist {
  const states: ChecklistItemState[] = [];
  const c = inspection.checklistCounts;
  (['verified', 'missed', 'explained', 'not_checked', 'pending'] as const).forEach((s) => {
    for (let i = 0; i < c[s]; i++) states.push(s);
  });
  const rng = makeRng(hashString(inspection.id));
  // Shuffle deterministically so verified items are not always first.
  for (let i = states.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = states[i] as ChecklistItemState;
    states[i] = states[j] as ChecklistItemState;
    states[j] = tmp;
  }
  const items: ChecklistItem[] = states.map((state, i) => {
    const item: ChecklistItem = { id: `${inspection.id}-ck${i + 1}`, name: CHECKLIST_NAMES[i] ?? `Item ${i + 1}`, state };
    if (state === 'verified') {
      item.timestamp = 20 + i * 31;
      item.image_url = `synthetic://checklist/${inspection.id}/${i + 1}?expires_in=900`;
    }
    if (state === 'explained') item.reason = 'Guest still in unit during clean; noted for follow-up';
    return item;
  });
  void now;
  return {
    status: inspection.status === 'completed' || inspection.status === 'failed' ? 'complete' : 'in_progress',
    counts: { ...c },
    items,
  };
}

export function evidenceFor(findingId: string, room: string): Finding['evidence'] {
  const slug = room.toLowerCase().replace(/\s+/g, '-');
  return {
    before: [{ url: `synthetic://evidence/${findingId}/before/${slug}?expires_in=900` }],
    after: [{ url: `synthetic://evidence/${findingId}/after/${slug}?expires_in=900` }],
  };
}

function costFor(rng: Rng, category: FindingCategory, severity: FindingSeverity): number {
  if (category === 'cleaning') return rng.int(4, 9) * 10; // re-clean visit
  if (category === 'lost_item') return rng.int(2, 15) * 10;
  if (severity === 'MINOR') return rng.int(15, 45) * 10;
  if (severity === 'MODERATE') return rng.int(50, 140) * 10;
  return rng.int(180, 300) * 10;
}

export function generateDataset(seed: number = DEFAULT_SEED, now: number = Date.now()): Dataset {
  const rng = makeRng(seed);
  const accounts: Account[] = [];
  const properties: Property[] = [];
  const cleaners: Cleaner[] = [];
  const reservations: Reservation[] = [];
  const turnovers: Turnover[] = [];
  const inspections: Inspection[] = [];
  const findings: Finding[] = [];

  let cleanerNameIdx = 0;
  for (const def of ACCOUNTS) {
    const { profile, ...account } = def;
    accounts.push(account);
    const words = HOME_WORDS[account.id] ?? ['Home'];

    // Properties
    const accProps: Property[] = [];
    for (let i = 0; i < account.homeCount; i++) {
      const word = words[i % words.length] as string;
      const num = Math.floor(i / words.length) + 1 + (i % 3 === 0 ? 0 : (i % 7) + 1);
      let name = `${word} ${num}`;
      while (accProps.some((p) => p.name === name)) name = `${word} ${num + accProps.length}`;
      const baselined = profile.baselinedHomes === undefined || i < profile.baselinedHomes;
      accProps.push({ id: `${account.id}-h${String(i + 1).padStart(3, '0')}`, accountId: account.id, name, baselineCount: baselined ? rng.int(1, 4) : 0 });
    }
    if (account.id === 'lakeside') {
      // Plant the named problem homes at stable positions.
      LAKESIDE_PATTERN_HOMES.forEach((n, k) => {
        const p = accProps[5 + k * 17];
        if (p) renameUnique(accProps, p, n);
      });
    }
    properties.push(...accProps);

    // Cleaners: one per ~6 homes, mixed English / Spanish.
    const cleanerCount = Math.max(4, Math.round(account.homeCount / 6));
    const accCleaners: Cleaner[] = [];
    for (let i = 0; i < cleanerCount; i++) {
      const es = i % 2 === 0;
      const pool = es ? CLEANERS_ES : CLEANERS_EN;
      const base = pool[(cleanerNameIdx + Math.floor(i / 2)) % pool.length] as string;
      const suffix = Math.floor(i / (2 * pool.length));
      accCleaners.push({
        id: `${account.id}-c${String(i + 1).padStart(2, '0')}`,
        accountId: account.id,
        name: suffix > 0 ? `${base} ${suffix + 1}` : base,
        language: es ? 'es' : 'en',
      });
    }
    cleanerNameIdx += 3;
    if (account.id === 'lakeside') {
      // Ensure the two planted cleaners exist with exact names, and no one else shares them.
      const pc0 = accCleaners[0];
      const pc1 = accCleaners[1];
      if (pc0) pc0.name = LAKESIDE_PATTERN_CLEANERS[0] as string;
      if (pc1) pc1.name = LAKESIDE_PATTERN_CLEANERS[1] as string;
      accCleaners.forEach((c, i) => {
        if (i > 1 && LAKESIDE_PATTERN_CLEANERS.includes(c.name)) c.name = `${c.name.split(' ')[0]} Alvarado`;
      });
    }
    cleaners.push(...accCleaners);
    const patternCleaners = account.id === 'lakeside' ? accCleaners.slice(0, 2) : [];
    const regularCleaners = account.id === 'lakeside' ? accCleaners.slice(2) : accCleaners;

    // Reservations, turnovers, inspections per home
    for (const prop of accProps) {
      const isPatternHome = account.id === 'lakeside' && LAKESIDE_PATTERN_HOMES.includes(prop.name);
      let patternCounter = 0;
      let day = HISTORY_DAYS + rng.int(0, 4); // check-in this many days ago
      let resIdx = 0;
      while (day > 0) {
        // Pattern homes run short back-to-back stays, so the problem shows up often.
        const nights = isPatternHome ? rng.int(1, 2) : rng.int(2, 5);
        const checkOut = day - nights;
        const res: Reservation = {
          id: `${prop.id}-r${++resIdx}`,
          propertyId: prop.id,
          guest: rng.pick(GUESTS),
          checkInDaysAgo: day,
          checkOutDaysAgo: checkOut,
        };
        reservations.push(res);
        day = checkOut - (isPatternHome ? 0 : rng.int(0, 2));
        if (checkOut < 0 || checkOut >= HISTORY_DAYS) continue;

        const cleaner = isPatternHome ? rng.pick(patternCleaners) : rng.pick(regularCleaners);
        // Lakeside: the new task type appears in the last 10 days and has no recording link attached.
        const isNewTask = account.id === 'lakeside' && checkOut <= 9 && rng.chance(0.4);
        const turnover: Turnover = {
          id: `${res.id}-t`,
          accountId: account.id,
          propertyId: prop.id,
          reservationId: res.id,
          cleanerId: cleaner.id,
          dayAgo: checkOut,
          taskType: isNewTask ? NEW_TASK_TYPE : STANDARD_TASK_TYPE,
        };
        turnovers.push(turnover);

        // Inspection rules
        const connected = checkOut < account.connectedDaysAgo;
        if (!connected || prop.baselineCount === 0 || isNewTask) continue;
        if (!isPatternHome && !rng.chance(profile.coverage)) continue;

        let status: Inspection['status'] = 'completed';
        let failureReason: FailureReason | undefined;
        if (isPatternHome) {
          patternCounter++;
          if (patternCounter % 3 === 1) {
            status = 'failed';
            failureReason = 'inspection too short';
          }
        } else if (rng.chance(checkOut < 14 && profile.recent ? profile.recent.baseFailRate : profile.baseFailRate)) {
          status = 'failed';
          failureReason = rng.pick<FailureReason>([
            'analysis failed',
            'analysis cancelled',
            'inspection could not be completed',
            'analysis failed',
          ]);
        }
        const hoursAgo = rng.int(1, 20);
        if (status === 'completed' && checkOut === 0 && hoursAgo < 6) status = 'processing';
        const insp: Inspection = {
          id: `insp_${prop.id}_${checkOut}_${resIdx}`,
          accountId: account.id,
          propertyId: prop.id,
          turnoverId: turnover.id,
          cleanerId: cleaner.id,
          dayAgo: checkOut,
          createdAt: now - checkOut * DAY_MS - hoursAgo * 3_600_000,
          status,
          checklistCounts: checklistCountsFor(
            rng,
            checkOut < 14 && profile.recent ? profile.recent.checklistRate : profile.checklistRate,
            status === 'failed',
          ),
          hasReport: status === 'completed',
          findingIds: [],
        };
        if (failureReason) insp.failureReason = failureReason;

        if (status === 'completed') {
          const nFindings = rng.chance(profile.findingRate) ? rng.int(1, 2) : 0;
          for (let f = 0; f < nFindings; f++) {
            const category = rng.pick<FindingCategory>(['damage', 'damage', 'cleaning', 'cleaning', 'lost_item']);
            const tpl = rng.pick(FINDING_TEMPLATES[category]);
            const severity: FindingSeverity = category === 'damage' && rng.chance(0.45) ? 'MODERATE' : 'MINOR';
            const id = `fnd_${insp.id}_${f + 1}`;
            const finding: Finding = {
              id,
              inspectionId: insp.id,
              accountId: account.id,
              propertyId: prop.id,
              description: tpl.text,
              room: tpl.room,
              severity,
              category,
              comparison: category === 'damage' ? (rng.chance(0.8) ? 'new' : 'pre_existing') : rng.chance(0.5) ? 'new' : 'not_compared',
              evidence: evidenceFor(id, tpl.room),
              video_timestamp_seconds: rng.int(15, 420),
              detectedDaysAgo: checkOut,
              actioned: rng.chance(profile.actionRate),
              status: 'new',
              claimable: false,
              estimatedCost: costFor(rng, category, severity),
            };
            findings.push(finding);
            insp.findingIds.push(id);
          }
          const c = insp.checklistCounts;
          insp.deliveryReason = insp.findingIds.length > 0 ? 'findings' : c.missed > 0 ? 'missed_checklist_steps' : rng.chance(0.15) ? 'below_threshold' : 'clean';
        }
        inspections.push(insp);
      }
    }
  }

  plantSummitClaim(findings, inspections, properties);
  plantActionedMajor(findings, inspections);
  assignStatuses(findings);
  return { seed, now, accounts, properties, cleaners, reservations, turnovers, inspections, findings };
}

/** Share of actioned findings a person dismissed (the false-positive signal). Kept small and steady across accounts. */
const DISMISS_SHARE = 0.07;
const DISMISS_REASONS: DismissReason[] = ['normal_for_home', 'too_minor', 'other'];

/**
 * Turns the `actioned` flag into a concrete status. Uses a hash of the finding id, not the shared
 * random stream, so adding or changing this never shifts any other generated data.
 * The planted findings keep the status they were given.
 */
function assignStatuses(findings: Finding[]): void {
  for (const f of findings) {
    f.claimable = f.category === 'damage' && f.comparison === 'new';
    if (!f.actioned || f.status !== 'new') {
      if (!f.actioned) f.status = 'new';
      continue;
    }
    const u = (hashString(`${f.id}:status`) % 10_000) / 10_000;
    let status: FindingStatus;
    if (u < DISMISS_SHARE) {
      status = 'dismissed';
      f.dismissReason = DISMISS_REASONS[hashString(`${f.id}:reason`) % DISMISS_REASONS.length] as DismissReason;
    } else if (f.claimable && u < DISMISS_SHARE + 0.12) status = 'claimed';
    else if (u < 0.55) status = 'task_created';
    else status = 'accepted';
    f.status = status;
  }
}

/** Summit: one MAJOR / damage / new finding detected 9 days ago, not yet actioned. Drives the claim clock. */
function plantSummitClaim(findings: Finding[], inspections: Inspection[], properties: Property[]): void {
  const target = inspections.find((i) => i.accountId === 'summit' && i.dayAgo === SUMMIT_CLAIM_DAYS_AGO && i.status === 'completed');
  if (!target) throw new Error('generator: no Summit inspection on claim day');
  const prop = properties.find((p) => p.id === target.propertyId);
  if (prop) renameUnique(properties.filter((p) => p.accountId === 'summit'), prop, 'Ridgeline Chalet 7');
  const id = `fnd_${target.id}_claim`;
  findings.push({
    id,
    inspectionId: target.id,
    accountId: 'summit',
    propertyId: target.propertyId,
    description: 'Large crack across the glass coffee table top',
    room: 'Living room',
    severity: 'MAJOR',
    category: 'damage',
    comparison: 'new',
    evidence: evidenceFor(id, 'Living room'),
    video_timestamp_seconds: 214,
    detectedDaysAgo: SUMMIT_CLAIM_DAYS_AGO,
    actioned: false,
    status: 'new',
    claimable: false,
    estimatedCost: 1850,
  });
  target.findingIds.push(id);
  target.deliveryReason = 'findings';
}

/** A MAJOR finding that was handled properly, so not every MAJOR finding is an alert. */
function plantActionedMajor(findings: Finding[], inspections: Inspection[]): void {
  const target = inspections.find((i) => i.accountId === 'pine' && i.dayAgo === 11 && i.status === 'completed');
  if (!target) return;
  const id = `fnd_${target.id}_major`;
  findings.push({
    id,
    inspectionId: target.id,
    accountId: 'pine',
    propertyId: target.propertyId,
    description: 'Mattress stained beyond cleaning',
    room: 'Primary bedroom',
    severity: 'MAJOR',
    category: 'damage',
    comparison: 'new',
    evidence: evidenceFor(id, 'Primary bedroom'),
    video_timestamp_seconds: 133,
    detectedDaysAgo: 11,
    actioned: true,
    status: 'task_created',
    claimable: false,
    estimatedCost: 1200,
  });
  target.findingIds.push(id);
  target.deliveryReason = 'findings';
}

export { round2 };
