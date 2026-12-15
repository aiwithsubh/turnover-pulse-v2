# AI build log

This app was built in a single session with **Claude Code** (Claude Opus 5.5), on 8 December 2026, for a same-day interview demo. This is an honest record of what I asked for, what was generated, and what had to be corrected.

## How I worked

I wrote one detailed master prompt. It specified the product, RapidEye's public API names and values, the synthetic data patterns, the feature priorities (P0, P1, P2), the free-only constraints and the quality gates. I handed that prompt to Claude Code in an empty folder. The prompt told it to show a short plan, build P0, pass every gate, deploy, and only then build the Worker and LLM layer. It also had to stop and ask me before anything that needed my logins or API keys.

## Main prompts

1. **The master prompt** (about 2,500 words): "Build Turnover Pulse…", covering the constraints, the API facts to model exactly, the synthetic data, the features in priority order, the architecture, the design and the production gates.
2. **Mid-build design correction:** "Use the design theme as of auttomat for this. Currently it feels like AI slop and is easily detectable that it's vibe coded with AI."
3. **Logins and keys:** done by me in my own terminal (`wrangler login`, `wrangler secret put …`). They never went into the chat or the repo.

## What Claude Code generated

- A seeded data generator (mulberry32) with the planted failure patterns, and tests proving each pattern exists.
- The health score with divide-by-zero guards, the five alert rules, the bilingual template engine, and the anti-hallucination validator.
- Standard Webhooks signing and verification with WebCrypto: the 300-second window, constant-time comparison and dedupe, all shared by the browser, the tests and the Worker.
- The React UI, a Cloudflare Worker (LLM chain, KV cache, D1 logging and rate limits, webhook receiver), `schema.sql` with a SQL version of the health score, and CI that deploys to GitHub Pages and smoke-tests the live URL.
- 79 unit tests, 23 Worker tests (in Miniflare) and 19 Playwright end-to-end tests, including axe accessibility, offline mode, a 375 px layout check and zero console errors.

## What was corrected along the way

These came from tests failing, from looking at the running app, or from my feedback. None were fixed by weakening a test.

| # | Problem | How it was found | Fix |
|---|---|---|---|
| 1 | The first data tuning scored Lakeside 69 ("watch"), not "at risk", and Gulf Shore scored "healthy" despite a stalled onboarding. | Printing the scores before writing the UI | Made Lakeside's decline recent, as the story says. Changed coverage to count every turnover after the PMS connected, so a stalled onboarding lowers coverage. Lakeside became 58.4 and Gulf 65.9. |
| 2 | Random noise could make healthy accounts trigger the recording-failure rule. | Reasoning about the probabilities | The rule needs at least 3 too-short failures **and** a rate above 20%, and a test checks only Lakeside fires. |
| 3 | The coverage rule would also fire for brand-new accounts. | Writing the alert rules | It now requires a healthy "before" period; new accounts are handled by the onboarding rule. |
| 4 | **Offline mode was broken:** lazy-loaded views couldn't load once the network dropped. | The Playwright test "works with the network blocked after load" failed | Removed lazy loading; everything ships in one 93 KB (gzip) bundle. |
| 5 | The design looked generic, like "AI slop". | My feedback | Rebuilt the stylesheet on my own brand system, auttomat: one blue (#1B17FF), a lavender-white background, Inter and Inter Tight 700 with tight tracking, uppercase blue labels, pill buttons and tinted status chips. Dropped the monospace numbers, dot pills, heartbeat icon and "Good morning" headline. Dark mode became an opt-in toggle. |
| 6 | After the restyle, the big score style leaked into the status chip, so "58" appeared huge inside it. | A screenshot review | Scoped the CSS selector. |
| 7 | The green "Healthy" chip had 4.39:1 contrast, below WCAG AA. | The axe test failed | Darkened the green. |
| 8 | The cleaner table scrolled sideways and couldn't be reached by keyboard. | The axe test (`scrollable-region-focusable`) failed | Tightened table padding and made table regions focusable. |
| 9 | The first draft of the demo script claimed "88 of 131" tasks and María as the default recipient. Both were wrong. | Printing the real alert facts before finalising the script | Corrected the script to the real numbers (none of 99 tasks inspected; Jake is the default recipient), and fixed the "99 of the 99" wording in the app. |
| 10 | Cloudflare's Vitest pool doesn't support Vitest 5, and Miniflare 5 changed its options format. | Install check, then a test startup error | Used Miniflare directly with `convertV4MiniflareOptions`. |
| 11 | Workers types and Node types clashed in one tsconfig. | `tsc` error | Split the Worker test typecheck into its own tsconfig. |
| 12 | `import.meta.env` crashed the warm-drafts script outside Vite. | Running the script | Used optional chaining. |
| 13 | Rate-limit counters in KV would exhaust KV's free 1,000 writes a day. | Checking free-tier limits | Moved the counters to D1 (100,000 writes a day) with an atomic upsert; KV is kept for the cache. |
| 14 | One Groq model (`llama-3.1-8b-instant`) couldn't be confirmed on the free table in the docs. | Docs check | Model IDs are in one config file, and failures fall through to Gemini, then Workers AI, then the template. `warm-drafts` reports which provider actually served each draft. |

## What I'd say about using AI tools

I used Claude Code like a fast pair programmer, with me as reviewer and product owner. I wrote the spec and the acceptance tests up front. I checked numbers against the data rather than trusting prose. I pushed back on design quality. And I treated every failing test as a real bug.
