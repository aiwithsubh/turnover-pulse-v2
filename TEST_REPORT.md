# Test report

Generated 15 December 2026 from `npm run gates` and Lighthouse CI. CI runs the same gates on every pull request and on `main`.

| Gate | Result | Detail |
|---|---|---|
| TypeScript strict (app, Worker, Worker tests) | Pass | 0 errors |
| ESLint and design-token lint | Pass | 0 errors; no hard-coded colours outside `tokens.css` |
| Unit tests and evals (Vitest) | **294 / 294** | 22 files, including 4 eval files and a check on the committed recordings |
| Worker tests (Miniflare, local) | **49 / 49** | providers mocked: LLM chain, `/health`, `/draft`, `/webhook`, triage, coach, copilot, insights, recipe, `/traces` |
| End-to-end (Playwright, Chromium, production build) | **51 / 51** | every page, approvals, I-don't-know, injection refusal, rollout, recipes, demo replay |
| Zero console errors or warnings | Pass | enforced by a fixture on every end-to-end test |
| Accessibility (axe, WCAG 2.1 A/AA) | 0 serious or critical | every page |
| No horizontal scroll at 375 px | Pass | every page |
| Lighthouse (desktop, built with the live API base) | **100 / 100 / 100** | performance, accessibility, best practices, on `/` and an account page |

## Eval results (CI gates these thresholds)

| Eval | Result | Gate |
|---|---|---|
| Triage ranking, Kendall tau vs a hand-labelled order | 0.778 | at least 0.70 |
| Triage grouping precision and recall (28 labelled pairs) | 100% / 100% | at least 90% |
| Coaching templates pass their own guardrails | 42 of 42 | all |
| Bad coaching replies rejected / good accepted | 14 of 14 / 3 of 3 | all |
| Injection scan: attacks caught / false positives | 24 of 24 / 0 of 17 | all / none |
| Copilot retrieval, right doc in top 3 | 21 of 21 | at least 80% |
| Copilot "I don't know" on out-of-scope questions | 8 of 8 | all |
| Copilot in-scope questions wrongly refused | 0 of 21 | at most 25% |
| Copilot bad answers rejected / good accepted | 8 of 8 / 2 of 2 | all |
| Request classifier on 10 held-out requests | 10 of 10 | at least 80% |

These sets are small and hand-written by the author. They catch regressions; they do not prove coverage. EVALS.md records what failed during tuning (including two real bugs the evals caught) and what is not measured.

## Live model run (recorded 2026-12-15, Worker deployed with both keys)

`npm run record` ran 22 real tasks. Gemini wrote 21 of them and every one passed the guardrails: triage lines for all 6 accounts, 9 coaching notes, 4 Copilot answers. Groq's `openai/gpt-oss-120b` wrote the Rough Edges wording. The 22nd task is the out-of-scope Copilot question, which correctly ends in "I don't know".
Groq returned HTTP 404 for `llama-3.1-8b-instant` (and, by inference, `llama-3.3-70b-versatile`, since Gemini answered every draft), although both are on Groq's public model list. That usually means those models are not enabled for this Groq project; check its model permissions in the Groq console. The provider chain handled it as designed by falling through to Gemini, but Groq is carrying only the one role until that is fixed.
This is one run of 22 tasks, so it shows the path works, not a pass rate. The recordings contain no emails, URLs, phone numbers or key-like strings (a test checks).

## What has not been tested

- Spanish note quality has not been read by a native speaker.
- Real-user phrasing of support questions.
- Load or concurrency beyond the Miniflare tests.
