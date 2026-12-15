/**
 * Knowledge base for the Support Copilot, in two clearly separated kinds. Every entry says which kind it is, and the UI shows it.
 *
 * - `rapideye`: paraphrased in my own words from RapidEye's public partner integration guide (https://api.rapideyeinspections.com/docs.md,
 *   read 2026-12-15). Each entry names the guide section it comes from. It is a summary, not a copy, and not a substitute for the guide.
 * - `author`: playbook advice I wrote as a plausible FDE practice. It is NOT RapidEye documentation and makes no claim about their internal process.
 */
export type KbOrigin = 'rapideye' | 'author';

export interface KbDoc {
  id: string;
  title: string;
  origin: KbOrigin;
  /** The guide section a `rapideye` entry summarises. */
  section?: string;
  paras: string[];
}

export const GUIDE_URL = 'https://api.rapideyeinspections.com/docs.md';
export const AUTHOR_SOURCE = 'Author playbook (not RapidEye documentation)';

export function sourceOf(d: KbDoc): string {
  return d.origin === 'rapideye' ? `RapidEye public partner guide, "${d.section}" (summary in my words; ${GUIDE_URL})` : AUTHOR_SOURCE;
}

export const KB: KbDoc[] = [
  // ---------- RapidEye public guide (paraphrased) ----------
  {
    id: 'webhook-events',
    title: 'The three inspection webhook events',
    origin: 'rapideye',
    section: 'What we send back to you',
    paras: [
      'RapidEye sends signed webhook deliveries as an inspection moves along. inspection.recording_completed fires once the cleaner has finished, and it carries the result of every checklist item. inspection.completed fires once the report is ready, including when nothing was found. inspection.failed fires instead of completed when the inspection ends with no report.',
      'The events echo your own task id and property id, so a handler can find its task without storing any RapidEye id. An inspection on a home that has been switched off sends no event even though it still finishes; read it through the findings, video and inspections routes instead.',
    ],
  },
  {
    id: 'latency',
    title: 'How long each stage takes',
    origin: 'rapideye',
    section: 'What we send back to you',
    paras: [
      'The checklist results arrive first: seconds after the inspection is sealed, usually under a minute after the cleaner taps Done, and at most about 2 minutes after the seal. The report comes later, typically hours after the inspection.',
      'An inspection that cannot be finished stays in processing. If it still cannot be completed after about two hours, or up to a day during a service outage, an inspection.failed event goes out with the reason "inspection could not be completed".',
    ],
  },
  {
    id: 'inspection-failed',
    title: 'Why an inspection fails',
    origin: 'rapideye',
    section: 'What we send back to you',
    paras: [
      'inspection.failed carries one of four reasons: analysis failed, analysis cancelled, inspection too short, or inspection could not be completed. There is no report or video for a failed inspection.',
      'To get a report after a failure, send a new task, or use Re-record on the inspection in RapidEye. The checklist results are not lost: the recording_completed event carries them, and it can arrive just after inspection.failed on a very short inspection. Treat that later event as the checklist results, not as a new status.',
    ],
  },
  {
    id: 'too-short-definition',
    title: 'What "inspection too short" means',
    origin: 'rapideye',
    section: 'Short inspections (changelog)',
    paras: [
      'An inspection of ten seconds or more gets a report, however few photos the home has. One under ten seconds ends in inspection.failed with the reason "inspection too short". The reason is also carried on failed inspections when you read them through the inspections route.',
      'So "too short" is about how long the recording ran, not about which rooms it covered. A manager can set the short-inspection threshold in the accountability settings.',
    ],
  },
  {
    id: 'webhooks',
    title: 'Verifying a webhook and handling delivery',
    origin: 'rapideye',
    section: 'Verifying our signature, Delivery semantics',
    paras: [
      'Deliveries follow the Standard Webhooks format. Each has webhook-id (the event id, the same on every retry), webhook-timestamp, and webhook-signature, which is v1, then the base64 HMAC-SHA256 of the id, the timestamp and the raw body joined with dots. Verify against the raw bytes before any JSON parsing, reject a timestamp more than 300 seconds from now in either direction, compare in constant time, accept if any listed signature matches (two are sent during a secret rotation), and dedupe on webhook-id.',
      'Delivery is at least once. There are six attempts over about 14 and a half hours (retries after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours). Answer 2xx within 10 seconds and do heavy work afterwards; redirects are not followed. Duplicates are expected and order is not guaranteed, so order inspection events by completed_at. Up to four deliveries can be in flight at once, and unknown event types should be ignored with a 2xx.',
      'A new webhook secret is sent with the date the old one stops, 7 days later by default. Until then both secrets verify.',
    ],
  },
  {
    id: 'recording-link-errors',
    title: 'Recording link refusals and what to do',
    origin: 'rapideye',
    section: 'Error codes, Requesting from us',
    paras: [
      'The recording link route never creates properties. roster_required means no roster has been confirmed yet, so send one. property_not_found means the property id is not in the roster. property_inactive means it was missing from the latest snapshot, so include it in the next import.',
      'property_not_activated has two causes, named in detail.reason. awaiting_activation: properties switch on a few seconds after an import applies, so wait and retry, then re-send the roster with a new idempotency key if it persists. switched_off_in_rapideye: a person switched it off and an import never changes that, so do not re-send.',
      'workspace_not_enabled means no import has applied yet, the account is paused, or the workspace was cancelled. task_property_conflict means that task id already has a link for another property; use a new task id.',
    ],
  },
  {
    id: 'roster',
    title: 'Roster imports',
    origin: 'rapideye',
    section: 'The roster',
    paras: [
      'A roster import sends the customer\'s complete property list with complete set to true. It needs an Idempotency-Key header, which is only for retrying the identical request. It runs in the background: poll the status url until it is applied. A rejected or failed import carries the reason, and the corrected roster goes with a new key.',
      'Send the full list again whenever homes are added or removed; a home missing from a later list stops accepting recordings but keeps its history. An empty roster, or one that would deactivate more than half of the present homes, is refused unless you confirm it explicitly. An applied import switches the listed active homes on, except homes a person switched off.',
    ],
  },
  {
    id: 'findings-model',
    title: 'What a finding contains',
    origin: 'rapideye',
    section: 'Findings route',
    paras: [
      'Each finding has a room, a description, a severity (MAJOR, MODERATE or MINOR), a category (damage, cleaning or inventory), and a comparison. These three are closed sets, so it is safe to branch on them. A finding also has evidence with before and after photos, and a video timestamp where the video showed it.',
      'comparison says new, pre_existing or not_compared. new means it was not in earlier photos of the home. pre_existing means it was already there, which is old wear rather than new damage. not_compared means no earlier photo showed that spot, so no claim is made either way; a home\'s first inspection reads this when nothing earlier existed.',
      'Findings are only available once the report is released; before that the route answers report_not_ready, which means not yet, not a failure. Photo links are short lived, valid for 900 seconds, so fetch the bytes when the webhook arrives and do not store the link.',
    ],
  },
  {
    id: 'false-positives',
    title: 'Finding states and why a finding is marked incorrect',
    origin: 'rapideye',
    section: 'Findings route',
    paras: [
      'A finding\'s state follows the team\'s own decision: to_review (nobody has decided), tracked (saved as a known finding, reported again only if it worsens), in_progress (being fixed, in a PMS task or marked), fixed, or incorrect (the team says the report was wrong).',
      'When a finding is incorrect, the decision carries a reason. normal_for_home is a wrong detection: the view is normal for the property, and the photo joins its baseline. too_minor is a right detection that does not matter, or the property was not ready, and nothing is learned from it. other carries the team\'s own words. The decision also says who made it: a person, an assistant on a person\'s request, a PMS task, or the team\'s automatic task rule.',
    ],
  },
  {
    id: 'checklist-steps',
    title: 'Checklist item results',
    origin: 'rapideye',
    section: 'Per-item checklist results',
    paras: [
      'Each checklist item reports one of four final states: verified (the inspection showed it done), missed (the inspection did not confirm it: it showed it not done, never showed it clearly, or the cleaner chose to finish without recording it again), explained (the cleaner gave a reason the camera missed something they did), or not_checked. While the inspection is still being checked an item is pending.',
      'So "missed" means the recording did not confirm the step, which is not always the same as the cleaner not doing it. Coaching notes should say the step was not confirmed on video and ask for it to be shown, and should name the real steps from that customer\'s checklist.',
    ],
  },
  {
    id: 'baselines',
    title: 'Baseline photos and tours',
    origin: 'rapideye',
    section: 'Setting up a home',
    paras: [
      'A baseline import adds one to 25 photos, or one Matterport tour alone, per request. Photos add and never replace; a photo the home already holds adds nothing. A tour replaces the home\'s existing tour, and the old one stays until the new import succeeds.',
      'Only one import runs per home at a time; a second request while one is running answers baseline_import_in_progress. Imports queue behind each other, so one can stay importing for some minutes: poll it rather than timing out and sending it again.',
      'Findings are marked new or pre_existing by comparing against these earlier views, so homes with no baseline give less certain findings.',
    ],
  },
  {
    id: 'report-delivery',
    title: 'Whether a report is sent to the team',
    origin: 'rapideye',
    section: 'What we send back to you',
    paras: [
      'inspection.completed carries a delivery block that says whether the report was sent to the property manager\'s team, following what they chose to receive. sent is true or false, and reason is findings, missed_checklist_steps, below_threshold or clean.',
      'A clean inspection still has a report at its report url, and its checklist block still lists every missed step. A manager can choose not to be sent damage that earlier photos already showed; then only the other findings count. If nothing arrives, check who the report recipients are in RapidEye before assuming a fault.',
    ],
  },
  {
    id: 'api-errors',
    title: 'API errors and keys',
    origin: 'rapideye',
    section: 'Authentication, Error codes',
    paras: [
      'invalid_key (401) means the key is missing, malformed or unknown, which is a configuration bug on your side. key_revoked (403) means the key was valid and was turned off, so ask support for a replacement. service_unavailable (503) and internal_error (500) are safe to retry and are never a reason to roll a key.',
      'Over 600 requests from one key in one five-minute window answers too_many_requests (429); retry after the next window starts and nothing is lost. insufficient_scope names the scope the request needed.',
    ],
  },
  {
    id: 'mcp-access',
    title: 'RapidEye\'s MCP server for customers',
    origin: 'rapideye',
    section: 'RapidEye in Claude, ChatGPT, Claude Code and Codex (MCP)',
    paras: [
      'RapidEye runs a remote Model Context Protocol server at its api host under /mcp, so a customer can use their own account from Claude, ChatGPT, Claude Code or Codex. It acts as the person who connected, never as a partner key. The customer signs in with RapidEye and chooses Full access or Read only; read only cannot use tools that make changes.',
      'It has fifty tools, seventeen that read and thirty three that write, and every write is marked as one so the client asks the person first. Limits are 60 tool calls a minute and 2,000 a day per connection, with 20 writes a minute. Some actions stay in the dashboard with no tool, such as deleting an inspection or a home, billing and re-recording.',
    ],
  },

  // ---------- Author playbook (not RapidEye documentation) ----------
  {
    id: 'slack-unmapped',
    title: 'Fix an unmapped Slack channel',
    origin: 'author',
    paras: [
      'An alert is "unmapped" when the account has a department, such as maintenance or cleaning, with no Slack channel assigned to it. The alert is then posted nowhere, so nobody sees it.',
      'To fix it, open the account integration profile, pick the department, and choose the channel the customer wants. Ask the ops lead for the channel name first. Then send a test alert and confirm it lands in that channel.',
      'If the channel is private, the customer must invite the integration to it before it can post. A channel that was renamed or archived shows up as unmapped again and needs the same fix.',
    ],
  },
  {
    id: 'too-short',
    title: 'Coaching a cleaner whose recordings keep failing as too short',
    origin: 'author',
    paras: [
      'A recording that fails as "inspection too short" ran for under ten seconds, so the cleaner stopped early or never really recorded. This is a behaviour issue, not a product fault.',
      'Check which cleaners and homes repeat it. One-off cases get a polite reminder. If the same cleaner repeats it, the note gets firmer and the property manager is told. Always cite the checklist steps that were not confirmed.',
      'Do not treat it as a product bug unless many cleaners on different accounts hit it with no common habit behind it.',
    ],
  },
  {
    id: 'low-bandwidth',
    title: 'Recordings that fail to upload on poor connections',
    origin: 'author',
    paras: [
      'A recording can finish on the phone but fail to upload when the home has weak wifi or cellular signal. The inspection then shows as failed or never arrives, even though the cleaner did everything right.',
      'First check whether the failures cluster at the same homes. If they do, ask the cleaner to keep the app open on a stronger connection until the upload completes. If failures cluster across several customers in rural or low-signal areas, treat it as a product issue and add it to the Rough Edges Report.',
      'Do not coach the cleaner for an upload failure. It is not their behaviour.',
    ],
  },
  {
    id: 'coverage-drop',
    title: 'Inspection coverage dropped',
    origin: 'author',
    paras: [
      'Coverage is the share of eligible turnovers that got an inspection. A sudden drop usually means one task type stopped carrying the recording link in the customer property management system.',
      'Compare the last 10 days with the 20 days before. Find the task type with the most uninspected turnovers and ask the ops lead whether the recording link is attached to that task type. Fixing the link restores coverage without any coaching.',
    ],
  },
  {
    id: 'claim-window',
    title: 'Damage claims and the 14-day window',
    origin: 'author',
    paras: [
      'In this prototype damage found after a guest stay is treated as claimable within 14 days of detection, and the days left shrink every day. Check the real window with the booking platform; this number is a working assumption, not RapidEye policy.',
      'An evidence packet should hold the property, the guest stay dates, the finding and room, the severity, the video timestamp, before and after photos, the estimated cost, and the inspection and finding ids. Send it to the ops lead with the deadline.',
      'Only new damage is claimable. Pre-existing damage is not.',
    ],
  },
  {
    id: 'onboarding-stages',
    title: 'Rollout stages and exit criteria',
    origin: 'author',
    paras: [
      'This prototype tracks rollout through connect, baseline, checklist, pilot, review and expand. Each stage has an exit criterion: homes synced, baseline coverage of at least 90 percent, steps being verified, pilot coverage of at least 80 percent with a first claimable catch, then a day-14 review.',
      'An account stuck in one stage for weeks needs a named next action and an owner. These thresholds are my choices, not RapidEye\'s.',
    ],
  },
  {
    id: 'renewal',
    title: 'Renewal readiness',
    origin: 'author',
    paras: [
      'Start the renewal conversation 60 days before an annual contract ends. Bring a value summary: damage caught and its estimated dollar value, claims filed, and hours saved.',
      'An account that is also at risk on health score needs a recovery plan before the renewal call, not after.',
    ],
  },
];
