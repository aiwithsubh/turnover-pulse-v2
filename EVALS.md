# Evals

Evals gate the build. Ranking and grouping are plain code, so they run on every CI build with no API keys.
Live-model evals (how well a real model writes the one-liners) run manually once keys are set, and their results are added here.

Run them: `npx vitest run tests/evals --silent=false`

## M2: Triage

| Eval | What it checks | Threshold | Latest |
|---|---|---|---|
| Ranking agreement | Kendall tau between the priority score's order and a hand-written human order over 9 groups | at least 0.70 | **0.778** |
| Top-3 overlap | How many of the human's top 3 are in our top 3 | at least 2 of 3 | **2 of 3** |
| Grouping precision | Of finding pairs we put in one group, the share a person would call the same issue (28 labelled pairs) | 100% | **100%** |
| Grouping recall | Of pairs a person calls the same issue, the share we grouped | 100% | **100%** |

How honest this is: the human order and the pair labels were written before looking at the scorer's output, and I did not tune
the weights to fit them. Where we disagree with the human order (our C above D, E above H, F above I) the scorer values a closing claim
window slightly more than I did. The set is small (9 groups, 8 findings in the pair eval), so treat it as a regression guard, not proof of quality.

## M2: Triage Agent contract (no live model)

These use a stub provider that returns hostile or sloppy replies, and check that the guardrails hold.

- A line with an invented number, no property name, a URL, markdown, an echoed instruction, or a bad length is rejected (7 cases).
- An id the orchestrator never sent is rejected, so a model cannot reach another tenant's finding.
- Finding text is sanitised and only ever appears inside the JSON data block, never in the system prompt.
- A reply that obeys an injected "ignore previous instructions" is rejected and the deterministic template is shown.
- The model never changes the ranking: ids and priorities are identical before and after.

## M3: Coaching and guardrails (no live model)

| Eval | What it checks | Threshold | Latest |
|---|---|---|---|
| Template quality | The fallback note for every cleaner who needs coaching (42 across 6 accounts) passes its own guardrails and cites a real checklist step | 100% | **42 of 42** |
| Output guardrails | Labelled corpus of 14 bad replies (threats about pay or the job, phone, email, invented counts, uncited or made-up steps, wrong language, URL, markdown, instruction echo, too long) and 3 good ones | all bad rejected, all good accepted | **14 of 14 rejected, 3 of 3 accepted** |
| Injection scan | 24 attack strings (English and Spanish, role swaps, prompt-leak requests, markup breakouts, tool abuse) and 17 ordinary field texts | all attacks caught, 0 false positives | **24 of 24 caught, 0 of 17 flagged** |

The injection eval found a real bug on its first run: `[INST] ... [/INST]` slipped through because of a misplaced word boundary in the scan. Fixed, and the case stays in the corpus.
Orchestrator tests also check: a cleaner from another account is refused, an injected account name keeps the model out of the loop entirely (template used, attempt counted), and only a first name is ever sent.
The corpora are small and hand-written. They guard against regressions; they do not prove coverage against attackers who have read this file.

## M5: Support Copilot and Rough Edges (no live model)

| Eval | What it checks | Gate | Latest |
|---|---|---|---|
| Retrieval | Right runbook doc in the top 3 for 21 paraphrased questions | at least 80% | **21 of 21** (top 1: 20 of 21) |
| "I don't know" | 8 out-of-scope questions get no answer and no answer-writing model call | 8 of 8 | **8 of 8** |
| Not wrongly refused | In-scope questions that end in "I don't know" after the 3-round loop | at most 25% | **0 of 21** |
| Answer guardrails | 8 bad answers (invented number, no or made-up citation, URL, markdown, PII, instruction echo, too short) and 2 good | all bad rejected, all good accepted | **8 of 8, 2 of 2** |
| Groundedness | Every no-model (quoted) answer cites passages it retrieved and invents no number | all | **21 of 21** |
| Request classifier | 10 held-out requests written after the classifier | at least 80% | **10 of 10** |
| Ranking | Low-bandwidth upload problem ranks first: 3 customers, 140 homes | exact | **pass** |

What went wrong along the way, so the numbers are not read as luck:
- The first sufficiency rule (score at least 2.5 AND query coverage at least 50%) wrongly refused **6 of 21** in-scope questions, because long questions contain words the runbook never uses. I added a strong-match path (score at least 5). That made one out-of-scope question ("How do I reset my email password?") get answered, because synonym expansion inflated its score. The fix: expanded queries are judged against the original question, and a model-written rewrite must keep at least one word the person wrote. Final: 0 of 21 wrongly refused and 8 of 8 out-of-scope refused. The thresholds were therefore tuned after seeing failures, on small sets, so expect some overfitting.
- The classifier's first 20 labelled requests were written by the same author as the keyword lists (20 of 20, which proves little). The 10 held-out ones are the more honest number.
- The runbook (14 docs) and the questions were written by one person. Real users will phrase things differently. Treat the retrieval score as a smoke test.

## M8: Support knowledge base grounded in RapidEye's public guide

The runbook was rebuilt: 14 entries are my summaries, section by section, of RapidEye's published partner integration guide (webhook events and timing, failure reasons, signature and delivery rules, recording-link refusals, roster imports, findings and their states, checklist results, baselines, report delivery, API errors, the MCP server). 7 remain my own playbook advice and are labelled as such. Every answer shows which kind each source is.

Reading the guide exposed things my earlier invented runbook and data got wrong, now fixed:
- "Inspection too short" means a recording under ten seconds, not "skipped some rooms".
- The reasons for marking a finding incorrect are `normal_for_home`, `too_minor` and `other`, not my "lighting / staging change / wrong room". The triage dismiss menu and seeded data now use RapidEye's.
- Analysis does not finish in about two minutes: checklist results arrive within about two minutes, the report hours later.
- A "missed" checklist step means the recording did not confirm it, not necessarily that the cleaner did not do it; coaching notes now say "not confirmed on video".
- I had invented "up to four baselines per home". Removed.

The retrieval questions were rewritten for the new corpus (some asked about facts that no longer exist). That is a change made after seeing results, so read these numbers with that in mind: retrieval top 3 is 27 of 27, out-of-scope questions get "I don't know" 8 of 8, and 2 of 27 in-scope questions are wrongly refused (under the 25% gate). The larger corpus also let one out-of-scope question ("Write me a poem about the ocean") through on a one-word match, which is why the strong-match path now also needs some query coverage.

Not done: my mock MCP server still has 6 read tools and a dry-run write, while RapidEye's real server has 50. The summary is of the guide as read on 2026-12-15 and will drift.

## M9: Live guide and hybrid search (real models, 2026-12-15)

Run by hand against the deployed Worker with Gemini as the answering model: 26 questions, 15 written in the guide's own words, 6 paraphrased with few shared words, 1 more in-scope question and 4 out of scope. This is not in CI because it needs live keys.

| Group | Result |
|---|---|
| In-scope, guide's wording (15) | 15 answered by the model from the right section |
| In-scope, paraphrased (6) | 5 answered by the model, 1 quoted |
| Other in-scope (1) | quoted |
| Out of scope (4: France, a poem, pizza, the football world cup) | 4 "I don't know", no irrelevant quotes |

Before hybrid search, on 19 questions: 14 of 16 in-scope were answered by the model and 2 of 3 out-of-scope questions got irrelevant quoted passages.

Limits: I read about eight answers against the guide and did not check all 26 line by line. The two quoted answers were both about cancelling a workspace; Groq returned 404 and Gemini's reply was rejected for markup. The question set was written by one person and run once, so treat the rates as indicative.

## M6: Rollout Tracker and recipes (no model for the logic)

These are deterministic, so they are tested as exact expectations on the seeded data rather than scored:
- Gulf: stuck at baselines (12 of 85 homes), flagged stalled, next action "65 more homes". Desert: declared pilot, data supports full rollout. Lakeside: declared full rollout, held at review by its at-risk health. Long-connected accounts are live, never stalled.
- Recipes: the condition is re-checked inside the orchestrator, so a subject that does not match, or belongs to another account, is refused (tested through the Worker as 422 and 404). Every action is a dry run or a draft; `create_task` is only ever called with `dry_run: true`.
- The cleaner message in the `step_missed` recipe is written by the Coaching Agent, so its guardrail corpus (M3) covers it.

Two things are assumptions, not measurements, and the UI says so: "checklist approved" is measured as steps being verified in inspections, and "hours saved" assumes 15 minutes to watch one walkthrough. The stage target days and exit thresholds are my choices, not RapidEye's.

## Not yet measured

- How often real Groq and Gemini output passes validation (triage lines, coaching notes, Copilot answers, Rough Edges wording), and whether real Spanish notes read naturally to a native speaker. This needs the user's keys (`GROQ_API_KEY`, `GEMINI_API_KEY` as Worker secrets).
