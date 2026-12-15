import type { AlertType } from './alerts';
import type { Language } from './types';

export type Tone = 'friendly' | 'direct';
export type Facts = Record<string, string | number>;

export interface Rendered {
  subject?: string;
  body: string;
}

/** Thrown when a template asks for a fact the alert did not provide. Tests make sure this never happens. */
export class MissingFactError extends Error {}

function f(facts: Facts, key: string): string {
  const v = facts[key];
  if (v === undefined || v === null || v === '') throw new MissingFactError(`missing fact: ${key}`);
  return typeof v === 'number' ? v.toLocaleString('en-US') : v;
}

/** "none of the 99" when every task is uninspected, otherwise "12 of the 99". */
function gapPhrase(facts: Facts): string {
  const missing = f(facts, 'uninspectedTasks');
  const total = f(facts, 'newTaskTotal');
  return missing === total ? `none of the ${total}` : `${missing} of the ${total}`;
}

function money(facts: Facts, key: string): string {
  const v = facts[key];
  if (typeof v !== 'number') throw new MissingFactError(`missing number: ${key}`);
  return `$${v.toLocaleString('en-US')}`;
}

type TemplateFn = (facts: Facts) => Rendered;

const recordingEn: Record<Tone, TemplateFn> = {
  friendly: (x) => ({
    body: `Hi ${f(x, 'cleanerFirstName')},

Thanks for all your work on the ${f(x, 'account')} homes. A quick tip from the inspection recordings: ${f(x, 'cleanerFailures')} of your last ${f(x, 'cleanerInspections')} recordings at ${f(x, 'homeList')} stopped early and came back as “inspection too short”.

When that happens the home can’t be checked, and the owner gets no report.

What helps:
• Start recording as you walk in, before you clean the first room.
• Walk slowly through every room on the checklist and show each item to the camera.
• Only stop the recording when you are back at the front door.

Thank you! Message me if anything in the app is unclear.`,
  }),
  direct: (x) => ({
    body: `Hi ${f(x, 'cleanerFirstName')},

${f(x, 'cleanerFailures')} of your ${f(x, 'cleanerInspections')} recordings at ${f(x, 'homeList')} (${f(x, 'account')}) failed as “inspection too short” in the last ${f(x, 'windowDays')} days.

Please keep recording until you have walked every room on the checklist, and only stop at the front door. Thanks.`,
  }),
};

const recordingEs: Record<Tone, TemplateFn> = {
  friendly: (x) => ({
    body: `Hola ${f(x, 'cleanerFirstName')}:

Gracias por tu trabajo en las casas de ${f(x, 'account')}. Un consejo rápido a partir de las grabaciones de inspección: ${f(x, 'cleanerFailures')} de tus últimas ${f(x, 'cleanerInspections')} grabaciones en ${f(x, 'homeList')} se detuvieron antes de tiempo y salieron como “inspección demasiado corta”.

Cuando eso pasa, la casa no se puede revisar y el propietario no recibe su informe.

Lo que ayuda:
• Empieza a grabar al entrar, antes de limpiar la primera habitación.
• Recorre con calma cada habitación de la lista y muestra cada punto a la cámara.
• Detén la grabación solo cuando vuelvas a la puerta de entrada.

¡Gracias! Escríbeme si algo de la aplicación no está claro.`,
  }),
  direct: (x) => ({
    body: `Hola ${f(x, 'cleanerFirstName')}:

${f(x, 'cleanerFailures')} de tus ${f(x, 'cleanerInspections')} grabaciones en ${f(x, 'homeList')} (${f(x, 'account')}) fallaron como “inspección demasiado corta” en los últimos ${f(x, 'windowDays')} días.

Por favor, sigue grabando hasta recorrer todas las habitaciones de la lista y detén la grabación solo en la puerta de entrada. Gracias.`,
  }),
};

const coverage: Record<Tone, TemplateFn> = {
  friendly: (x) => ({
    subject: `Quick check on the “${f(x, 'newTaskType')}” task in ${f(x, 'pms')}`,
    body: `Hi ${f(x, 'opsLeadFirstName')},

I was looking at ${f(x, 'account')}’s inspection coverage this morning and spotted something worth a quick check. Over the last ${f(x, 'recentDays')} days, ${f(x, 'coverageNowPct')}% of turnovers were inspected, down from ${f(x, 'coveragePriorPct')}% before.

Most of the gap comes from one place: ${gapPhrase(x)} “${f(x, 'newTaskType')}” tasks ${x.uninspectedTasks === x.newTaskTotal ? 'has an inspection' : 'have no inspection'}. That pattern usually means the recording link isn’t attached to that task type in ${f(x, 'pms')}, so cleaners never see it.

Could you check whether the link is on the “${f(x, 'newTaskType')}” task template? I’m happy to jump on a call and fix it together.

Best,
Customer Success`,
  }),
  direct: (x) => ({
    subject: `${f(x, 'account')}: coverage down to ${f(x, 'coverageNowPct')}%`,
    body: `Hi ${f(x, 'opsLeadFirstName')},

${f(x, 'account')}’s inspection coverage dropped to ${f(x, 'coverageNowPct')}% over the last ${f(x, 'recentDays')} days (from ${f(x, 'coveragePriorPct')}%). ${gapPhrase(x).replace(/^n/, 'N')} “${f(x, 'newTaskType')}” tasks ${x.uninspectedTasks === x.newTaskTotal ? 'has an inspection' : 'have no inspection'}.

Can you confirm the recording link is attached to the “${f(x, 'newTaskType')}” task type in ${f(x, 'pms')}? That should bring coverage straight back.

Thanks,
Customer Success`,
  }),
};

const claim: Record<Tone, TemplateFn> = {
  friendly: (x) => ({
    subject: `Damage claim for ${f(x, 'home')}: ${f(x, 'daysLeft')} days left to file`,
    body: `Hi ${f(x, 'opsLeadFirstName')},

A heads-up on a damage claim that’s still open at ${f(x, 'home')} (${f(x, 'account')}). We’re on day ${f(x, 'dayNumber')} of the ${f(x, 'claimWindowDays')}-day Airbnb/Vrbo claim window, so there are ${f(x, 'daysLeft')} days left (deadline ${f(x, 'deadline')}).

What happened
• Finding: ${f(x, 'description')} (${f(x, 'room')})
• Severity: MAJOR damage, new since the baseline
• Guest stay: ${f(x, 'guest')}, ${f(x, 'checkIn')} to ${f(x, 'checkOut')}
• Evidence: video at ${f(x, 'videoTimestamp')}, plus before and after photos
• Estimated cost: ${money(x, 'estimatedCost')}

Everything the claim needs is in the packet. Want me to send it over so you can file today?

Best,
Customer Success`,
  }),
  direct: (x) => ({
    subject: `File by ${f(x, 'deadline')}: ${f(x, 'home')} damage claim`,
    body: `Hi ${f(x, 'opsLeadFirstName')},

${f(x, 'home')} (${f(x, 'account')}) has an unfiled MAJOR damage claim: ${f(x, 'description')} (${f(x, 'room')}), estimated ${money(x, 'estimatedCost')}.

Guest ${f(x, 'guest')} stayed ${f(x, 'checkIn')} to ${f(x, 'checkOut')}. Evidence: video at ${f(x, 'videoTimestamp')} plus before and after photos.

Day ${f(x, 'dayNumber')} of ${f(x, 'claimWindowDays')}: file by ${f(x, 'deadline')} (${f(x, 'daysLeft')} days left).

Thanks,
Customer Success`,
  }),
};

const onboarding: Record<Tone, TemplateFn> = {
  friendly: (x) => ({
    subject: `Getting the rest of ${f(x, 'account')}’s homes live`,
    body: `Hi ${f(x, 'opsLeadFirstName')},

Great to have ${f(x, 'account')} connected through ${f(x, 'pms')}. ${f(x, 'baselinedHomes')} of your ${f(x, 'homes')} homes already have a baseline, which is a good start. The other ${f(x, 'remainingHomes')} need one before new damage can be spotted after each stay.

A baseline is one walk-through video per home, recorded during a normal clean. An easy way to fit it in is to record it at each home’s next turnover.

I’d be glad to walk your team through it on a ${f(x, 'callMinutes')}-minute call this week. What time suits you?

Best,
Customer Success`,
  }),
  direct: (x) => ({
    subject: `${f(x, 'account')}: ${f(x, 'baselinedHomes')} of ${f(x, 'homes')} homes have a baseline`,
    body: `Hi ${f(x, 'opsLeadFirstName')},

${f(x, 'account')} connected ${f(x, 'pms')} ${f(x, 'connectedDays')} days ago, but only ${f(x, 'baselinedHomes')} of ${f(x, 'homes')} homes (${f(x, 'baselinePct')}%) have a baseline. The remaining ${f(x, 'remainingHomes')} can’t be checked for new damage until they do.

Can we do a ${f(x, 'callMinutes')}-minute call this week to plan the rest?

Thanks,
Customer Success`,
  }),
};

const expansion: Record<Tone, TemplateFn> = {
  friendly: (x) => ({
    subject: `What ${f(x, 'account')}’s numbers say about ${f(x, 'upgradeTier')}`,
    body: `Hi ${f(x, 'opsLeadFirstName')},

I’ve been looking at how ${f(x, 'account')} uses inspections and wanted to share something. Over the last ${f(x, 'windowDays')} days your team reached ${f(x, 'checklistPct')}% checklist completion and turned ${f(x, 'actionedPct')}% of findings (${f(x, 'actioned14')} of ${f(x, 'findings14')}) into work orders, across ${f(x, 'inspections14')} inspections. That is a team getting real value out of every inspection.

On the ${f(x, 'upgradeTier')} tier you’d add video inspections and owner reports, so your owners see that work too.

Would a short comparison for your ${f(x, 'homes')} homes be useful?

Best,
Customer Success`,
  }),
  direct: (x) => ({
    subject: `${f(x, 'account')}: ready for ${f(x, 'upgradeTier')}?`,
    body: `Hi ${f(x, 'opsLeadFirstName')},

${f(x, 'account')} is on ${f(x, 'tier')} but working like an ${f(x, 'upgradeTier')} customer: ${f(x, 'checklistPct')}% checklist completion and ${f(x, 'actionedPct')}% of findings actioned over ${f(x, 'windowDays')} days (${f(x, 'inspections14')} inspections).

${f(x, 'upgradeTier')} adds video and owner reports for your ${f(x, 'homes')} homes. Worth a quick look?

Thanks,
Customer Success`,
  }),
};

/** Which alert types offer a Spanish version (cleaner coaching notes). */
export function supportsLanguage(type: AlertType, language: Language): boolean {
  return language === 'en' || type === 'recording_failures';
}

export function renderTemplate(type: AlertType, facts: Facts, tone: Tone, language: Language): Rendered {
  switch (type) {
    case 'recording_failures':
      return (language === 'es' ? recordingEs : recordingEn)[tone](facts);
    case 'coverage_drop':
      return coverage[tone](facts);
    case 'claim_clock':
      return claim[tone](facts);
    case 'stalled_onboarding':
      return onboarding[tone](facts);
    case 'expansion':
      return expansion[tone](facts);
  }
}

export function renderedToText(r: Rendered): string {
  return r.subject ? `Subject: ${r.subject}\n\n${r.body}` : r.body;
}
