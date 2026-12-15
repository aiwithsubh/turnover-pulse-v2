/**
 * Synthetic customer requests, hand-written for the demo (invented accounts, invented words).
 * `theme` is the ground-truth label used only by the eval; the app classifies from the text with rules.
 * `homes` is how many homes the customer said are affected.
 */
export type Theme = 'upload_low_bandwidth' | 'slack_unmapped' | 'task_link_missing' | 'blurry_baseline' | 'report_email_bounce' | 'lighting_false_positive' | 'billing' | 'other';

export interface CustomerRequest {
  id: string;
  accountId: string;
  daysAgo: number;
  text: string;
  homes: number;
  theme: Theme;
}

export const REQUESTS: CustomerRequest[] = [
  { id: 'r01', accountId: 'lakeside', daysAgo: 3, homes: 60, theme: 'upload_low_bandwidth', text: 'Our cleaners at the lake cabins say the recording finishes but never uploads, the cell signal out there is terrible. About 60 homes are affected.' },
  { id: 'r02', accountId: 'redwood', daysAgo: 5, homes: 50, theme: 'upload_low_bandwidth', text: 'Inspections from our mountain properties keep failing to upload on weak wifi. The cleaners did the full walkthrough. Around 50 homes have this.' },
  { id: 'r03', accountId: 'desert', daysAgo: 8, homes: 30, theme: 'upload_low_bandwidth', text: 'Videos get stuck uploading at our remote desert homes because of poor connection. Roughly 30 homes.' },
  { id: 'r04', accountId: 'lakeside', daysAgo: 12, homes: 3, theme: 'upload_low_bandwidth', text: 'Birch Point 11 upload stuck again, low signal in that area.' },
  { id: 'r05', accountId: 'gulf', daysAgo: 2, homes: 1, theme: 'slack_unmapped', text: 'The maintenance alerts are not showing up in our Slack. Someone said the channel is unmapped.' },
  { id: 'r06', accountId: 'pine', daysAgo: 9, homes: 1, theme: 'slack_unmapped', text: 'We renamed our cleaning channel in Slack and now the alerts stopped arriving.' },
  { id: 'r07', accountId: 'gulf', daysAgo: 6, homes: 25, theme: 'task_link_missing', text: 'Lots of our new Deep Clean tasks have no inspection. I think the recording link is not on that task type in our PMS.' },
  { id: 'r08', accountId: 'lakeside', daysAgo: 4, homes: 40, theme: 'task_link_missing', text: 'Coverage dropped since we created the Turnover Plus task type, no recording link on it.' },
  { id: 'r09', accountId: 'summit', daysAgo: 15, homes: 6, theme: 'blurry_baseline', text: 'The baseline photos for six homes look blurry, can we redo them?' },
  { id: 'r10', accountId: 'desert', daysAgo: 20, homes: 4, theme: 'blurry_baseline', text: 'Baseline video is too dark and out of focus in four homes.' },
  { id: 'r11', accountId: 'summit', daysAgo: 7, homes: 1, theme: 'report_email_bounce', text: 'The owner report email bounced, I think the recipient address is wrong.' },
  { id: 'r12', accountId: 'pine', daysAgo: 11, homes: 1, theme: 'report_email_bounce', text: 'Our reports are not being delivered to the new ops manager email.' },
  { id: 'r13', accountId: 'lakeside', daysAgo: 10, homes: 5, theme: 'lighting_false_positive', text: 'Several findings are just shadows from poor lighting in the bathrooms, can we reduce those false alarms?' },
  { id: 'r14', accountId: 'redwood', daysAgo: 13, homes: 8, theme: 'lighting_false_positive', text: 'Too many dark-room findings that are only lighting, we keep dismissing them.' },
  { id: 'r15', accountId: 'redwood', daysAgo: 18, homes: 3, theme: 'lighting_false_positive', text: 'Shadow in the hallway flagged as a stain, lighting issue again.' },
  { id: 'r16', accountId: 'summit', daysAgo: 22, homes: 0, theme: 'billing', text: 'Can you resend the invoice for last month and update the billing contact?' },
  { id: 'r17', accountId: 'pine', daysAgo: 25, homes: 0, theme: 'other', text: 'Can we get a quick training session for two new cleaners next week?' },
  { id: 'r18', accountId: 'gulf', daysAgo: 28, homes: 0, theme: 'other', text: 'Is there a way to export all findings from last quarter to a spreadsheet?' },
  { id: 'r19', accountId: 'desert', daysAgo: 1, homes: 0, theme: 'other', text: 'Thanks, the pilot is going well. We would like to talk about adding more homes.' },
  { id: 'r20', accountId: 'redwood', daysAgo: 16, homes: 1, theme: 'slack_unmapped', text: 'Cleaning alerts channel in Slack never receives anything, unmapped department I believe.' },
];
