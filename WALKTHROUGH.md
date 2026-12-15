# Walkthrough: how Turnover Pulse works

This explains every part of the app in plain English, so you can answer any "how does that work?" question on the call. Files are listed in the order the data flows.

---

## 1. The data: `src/lib/generator.ts` and `src/lib/prng.ts`

**What it does.** It builds a believable 30-day history for four accounts: 595 homes, about 4,000 turnovers, about 3,200 inspections and about 500 findings.

**Why it's always the same.** It uses a tiny random-number generator called **mulberry32** with a fixed seed (`20261208`). A seeded generator gives the same "random" numbers in the same order every time, so the demo is identical on every rehearsal. Dates are stored as "days ago" rather than calendar dates, so the demo never goes stale: Summit's damage is always 9 days old, whatever day you open it.

**The planted problems** (each one has a unit test that proves it's there):

| Account | Planted pattern |
|---|---|
| Lakeside Stays | Birch Point 4, Heron Bay 11 and Lakeview Loft 2 fail "inspection too short" about 1 time in 3. All of those recordings were made by María González (Spanish) and Jake Turner (English). |
| Lakeside Stays | A new task type, "Same-day flip", appeared 10 days ago with no recording link attached, so coverage fell from about 94% to 66%. Recent recordings and checklists also slipped. |
| Summit Vacation Co | One MAJOR / damage / new finding (cracked glass coffee table, Ridgeline Chalet 7, $1,850) was detected 9 days ago and never actioned. |
| Gulf Shore Rentals | Connected 6 days ago; only 12 of 85 homes have a baseline. |
| Pine & Harbor | Photos tier with 95% checklist completion and about 90% of findings actioned. |

Checklist items aren't stored for all 3,000+ inspections. They are rebuilt on demand from each inspection's ID (`buildChecklist`), so payloads always carry real-looking items such as `"Kitchen: counters wiped"`, while memory stays small.

**Names match RapidEye's public API exactly.** See `src/lib/types.ts`: `pending | recording | processing | completed | failed`, the four failure reasons, `delivery.reason`, checklist `counts`, and finding `severity` / `category` / `comparison`.

---

## 2. The health score: `src/lib/score.ts`

For each account it looks at the last 14 days and computes six numbers between 0 and 1. Each is multiplied by its weight:

- **Coverage (30):** inspections ÷ turnovers. A turnover counts if it happened after the account connected its PMS, including at homes with no baseline yet. That's why Gulf Shore's stalled onboarding shows up as low coverage.
- **Recording success (20):** 1 − failed ÷ inspections.
- **Checklist completion (15):** verified ÷ (verified + missed).
- **Report delivery (10):** completed reports ÷ inspections.
- **Findings actioned (15):** actioned ÷ findings.
- **Trend (10):** compares the first five parts with the prior 14 days. Flat is worth 5 points; a 1-point gain or drop moves it by 0.5.

**Divide-by-zero guard.** Every ratio goes through `safeRatio(num, den, fallback)`. If there's nothing to divide by, it returns a sensible fallback instead of `NaN` or `Infinity`:
- 0 for "no evidence it's working": no inspections means 0% recording success.
- 1 for findings actioned when there were no findings: nothing was left undone.

The tests cover an account with zero inspections, one with no findings, one with no data at all, and an unknown account.

**The sparkline** shows the same five-part score over a rolling 7-day window for each of the last 14 days. Before an account connected, there are gaps rather than fake zeros.

---

## 3. The five alert rules: `src/lib/alerts.ts`

All thresholds live in one `RULES` object, so the code, the tests and this document use the same numbers.

1. **Recording failures.** Over 30 days, find homes with at least 3 "inspection too short" failures **and** a too-short rate above 20%. One alert lists all such homes for the account. The recipients are the cleaners who made those recordings, each with their language. The fix is a coaching note to the selected cleaner, in English or Spanish.
2. **Coverage drop.** Coverage over the last 10 days is below 70%, **and** it was at least 80% on days 10–29. Without the second condition, a brand-new account would trigger it; that's an onboarding problem, handled by rule 4. The rule then finds the task type with the most uninspected turnovers, which is how it names "Same-day flip" as the cause. The fix is an email to the ops lead asking whether the recording link is attached to that task type.
3. **Claim clock.** A finding that is `MAJOR`, `comparison: new`, not actioned, and between day 7 and day 14 since detection. Airbnb and Vrbo claims must be filed within 14 days. The fix is a claim packet and email: day 9 of 14, 5 days left, $1,850.
4. **Stalled onboarding.** Connected for more than 5 days, and fewer than 50% of homes have a baseline. The fix is a walkthrough email offering a 15-minute call.
5. **Expansion signal.** A Photos-tier account that has finished onboarding, with at least 100 inspections and 20 findings in 14 days, checklist completion of 90% or more, and at least 75% of findings actioned. The fix is an upgrade suggestion that quotes their own numbers (Operations adds video and owner reports).

Every alert carries `facts`, a flat list of the exact numbers and names behind it. The templates, the LLM and the anti-hallucination check all use these same facts.

---

## 4. Drafts: `src/lib/templates.ts`, `src/lib/draft.ts`, `worker/src/llm.ts`, `src/lib/validate.ts`

**One entry point:** `draftFix(alert, { tone, language })` in `draft.ts`.

**Layer 1, templates (always available).** There is one hand-written template per alert type, in a Friendly and a Direct tone, plus Spanish for cleaner notes. They're filled with the alert's facts. If a template asks for a fact that doesn't exist, it throws an error; it never prints "undefined". A unit test renders every template for every seeded alert and recipient, and checks there's no `undefined`, `NaN` or `{{`.

**Layer 2, the LLM (only when the Worker is reachable).**
1. The browser pings `/health` once, with a 2-second timeout. If that fails, it's **Local mode** and templates are used. No error is shown.
2. Otherwise it posts the alert's facts to the Worker's `/draft` and waits at most **8 seconds**.
3. The Worker tries providers in order: **Groq → Gemini → Workers AI**.
   - Each attempt has a **6-second timeout**.
   - A timeout or 5xx gets **one retry with jitter**, a short random pause so retries don't arrive in lockstep.
   - A **429** (quota) moves straight to the next provider without retrying, because hammering a provider that said "slow down" wastes time.
   - The whole chain must finish inside 7 seconds, so the browser always hears back within its 8-second budget.
4. Model IDs live in one file, `worker/src/config.ts`. All are fast, non-reasoning models on free tiers: `llama-3.1-8b-instant` (Groq), `gemini-3.5-flash-lite` (Gemini) and `@cf/meta/llama-3.2-3b-instruct` (Workers AI).

**The anti-hallucination check (`validate.ts`).** This runs in the Worker and again in the browser. A reply is thrown away if any of these is true:
- it is empty or longer than 1,200 characters
- it contains markdown, placeholders such as `[Your Name]` or `{{x}}`, or refusal text ("I'm sorry, I can't…")
- it leaves out the account name or any key fact, such as days left or the cost
- **it contains any number that isn't in the facts**

For the last check, every number in the reply is normalised ("$1,850.00" → "1850") and must appear somewhere in the facts. That catches invented statistics like "claims pay out 85% of the time". A rejected reply moves to the next provider, and finally to the template.

**Caching.** A valid reply is stored in Cloudflare KV for 7 days. The key is a SHA-256 hash of (alert type, facts, tone, language), so the same question gets the same answer instantly. **Regenerate** skips the cache. `npm run warm-drafts` fills the cache for every demo alert before the call.

**Quota protection.** The Worker allows 10 drafts per IP per minute and 300 a day overall; past that it answers "use the template". The counters live in **D1**, not KV, because KV's free tier allows only 1,000 writes a day while D1 allows 100,000. Each counter is a single atomic `INSERT … ON CONFLICT DO UPDATE … RETURNING count`. Every draft request is logged to `draft_log` with provider, model, latency and fallback reason, but **no message content**. The footer's "AI usage today" counter reads from that table.

**Why the keys stay in the Worker.** Anything shipped to the browser is public: anyone can open DevTools and read it. The Groq and Gemini keys are Worker secrets (`wrangler secret put`), so they never enter the repo or the page. Workers AI needs no key; it's a binding inside Cloudflare.

---

## 5. Webhooks: `src/lib/webhook.ts`, `src/lib/events.ts`, `src/state/store.tsx`

**Signing (sender side).**
1. Take the `webhook-id`, the current Unix timestamp, and the exact body text.
2. Join them as `id.timestamp.body`.
3. Compute HMAC-SHA256 of that string using the secret (a `whsec_` + base64 key, Standard Webhooks style).
4. Send the headers `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64 signature>`.

**Verifying (receiver side), step by step.** The same `verifyWebhook` function runs in the browser demo, the unit tests and the Worker.
1. **Headers.** All three must be present and well formed, otherwise reject (`malformed_headers`).
2. **Timestamp window.** Reject anything more than 300 seconds old or more than 300 seconds in the future.
3. **Signature.** Recompute the HMAC over `id.timestamp.body` and compare it with each `v1,` signature in the header, in **constant time**.
4. **Duplicate.** If this `webhook-id` was already processed, ignore it.

**Why 300 seconds?** Without a time limit, an attacker who captures one real request could replay it forever. Signing the timestamp means it can't be edited, so an old capture becomes useless after 5 minutes. Five minutes also leaves room for normal clock drift and retries.

**Why dedupe?** RapidEye delivers webhooks "at least once": after a timeout it resends, so the same event can arrive twice. Without dedupe, one failed inspection could be counted twice. The browser keeps a set of processed IDs. The Worker uses `webhook_id` as the **primary key** in D1 with `INSERT OR IGNORE`, which is atomic, so even two simultaneous copies can't both be accepted. Dedupe only happens **after** the signature passes, so forged requests can't fill the list and block a real event.

**Why constant-time comparison?** A normal `==` stops at the first differing byte, so a wrong guess that's "closer" takes slightly longer. Over many tries, an attacker can use that timing to rebuild a valid signature byte by byte. `timingSafeEqual` always XORs every byte and checks the total at the end, so the time taken reveals nothing.

**The demo panel.** "Send" builds a realistic payload, signs it with a public demo secret, verifies it, and if valid applies it to the data (`applyEvent`). The receiver applies what it parsed from the verified body, not the sender's object. "Replay" resends the identical request and the dedupe check rejects it. "Tamper" edits the body but keeps the old signature, so the signature check fails. If the Worker is connected, each delivery is also posted to the real `/webhook` endpoint and its answer appears in the log. The Worker accepts the public demo secret but labels those events `demo`, separately from the real `WEBHOOK_SECRET`.

A single event barely moves a 140-home account's score (for example 58.37 → 58.31), which is correct: one recording among ~340 shouldn't swing it. The panel shows the exact delta, and you can watch the failing home's numbers tick up in the table.

---

## 6. The SQL: `worker/schema.sql`

- **Tables:** `accounts, properties, cleaners, reservations, inspections, checklist_items, findings, webhook_events`, plus `draft_log` and `rate_counters` for operations. CHECK constraints enforce the API's enum values. For example, a checklist `reason` is only allowed when `state = 'explained'`, and `baseline_count` must be 0–4.
- **The view `account_health_14d`** computes the same health score in SQL:
  1. It defines two windows, the current 14 days and the prior 14 days.
  2. For each account and window it counts eligible turnovers, inspections, failures, reports, checklist results and actioned findings, in separate CTEs (`WITH` blocks).
  3. It turns those counts into the five ratios, wrapping every division in `NULLIF(den, 0)` so dividing by zero gives `NULL` instead of an error. `COALESCE` then substitutes the same fallbacks as the TypeScript version.
  4. It joins current to prior to compute the trend, adds the weighted parts, and labels the status.

  A Worker test runs the view against an account with no data and checks that it returns finite numbers.

---

## 7. What would change for RapidEye's real API

| Today (synthetic) | With read access |
|---|---|
| `generateDataset()` | A small sync job calling `GET /v1/inspections` (with `updated_since`) and `/findings`, paging and respecting **600 requests per key per 5 minutes**, storing rows in the D1 tables above |
| Browser demo signing | RapidEye signs; the Worker's `/webhook` already verifies, dedupes and stores real events with `WEBHOOK_SECRET` |
| Evidence illustrations | Real `evidence.before/after[].url`, fetched fresh when the claim packet opens, because media links expire after **900 seconds** |
| Turnovers from generated reservations | Turnovers from the PMS integration (Guesty, Breezeway, …) or from RapidEye's own task data |
| Score in TypeScript | The `account_health_14d` view, or the TypeScript, which has identical logic |

The scoring, alert rules, drafts, validator and UI don't change.

---

## 8. Production safeguards in the front end

- **Error boundary per view** (`components/ui.tsx`): one bug shows "Reload view" instead of a blank page.
- **Hash routing** (`#/account/lakeside`): GitHub Pages never returns a 404 on refresh or deep links.
- **One bundle, no lazy chunks**: once loaded, the app keeps working with the network off. An end-to-end test proves it.
- **Copy works everywhere**: the Clipboard API first; if blocked, it selects the text and asks you to press ⌘C.
- **No third-party requests**: fonts are self-hosted and there is no analytics.
- **Design**: the auttomat theme, with one blue (#1B17FF), Inter and Inter Tight, uppercase blue labels, soft cards and pill buttons. Status always shows text as well as colour. The dark theme is a toggle that's remembered.
