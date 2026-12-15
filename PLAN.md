# PLAN.md: Turnover Pulse v2, the FDE command center (M0 audit and plan)

Status: **proposal, no code written.** Nothing below starts until you approve it and answer the decisions in section 7.

## 1. What exists today (v1, commit e800b21)

A deployed, tested prototype: 6,905 lines across `src/`, `worker/`, `scripts/`, `tests/`.

| Area | What is there | v2 verdict |
|---|---|---|
| **Data** `src/lib/generator.ts`, `prng.ts`, `types.ts` | Seeded dataset (mulberry32, seed 20261208), exact RapidEye enums, planted stories (Lakeside, Summit claim, Pine) | **Keep, extend.** Add FAR fields, contract renewal date, rollout stage, tickets, customer requests |
| **Scoring** `score.ts`, `analytics.ts` | Six-signal health score, `safeRatio`, trend, claim window helpers | **Keep, change weights.** The brief's six signals are coverage, recording, checklist, delivery, FAR, false-positive rate. v1 has no false-positive signal and a trend term the brief doesn't list |
| **Alerts** `alerts.ts` | 5 deterministic rules with facts and key facts | **Keep as inputs** to Triage, Coaching and Rollout. Not shown as a separate "Alerts" screen any more |
| **Drafts** `templates.ts`, `validate.ts`, `draft.ts` | Template engine, number-validator, Worker-first draft flow | **Keep the validator and template fallback.** Coaching Agent reuses both |
| **Webhooks** `webhook.ts`, `events.ts`, `WebhookPanel` | Real Standard Webhooks HMAC, replay and tamper demo | **Keep**, move into the Ops tab as "Ingestion" |
| **LLM chain** `worker/src/llm.ts` | Groq → Gemini → Workers AI, 6 s per attempt, retry, validator, KV cache, rate limits | **Refactor into the `LLMProvider` interface** (section 4). Logic carries over |
| **Worker** `worker/src/index.ts`, `schema.sql` | `/draft`, `/webhook`, `/events`, `/usage`; D1 with 8 domain tables plus logs | **Keep and extend.** Add traces, approvals, evals, tickets, requests tables |
| **UI** `src/views`, `components`, `styles.css` | Home, Account, Claim, Recap views; auttomat theme; dark toggle | **Rebuild on new tokens** (section 3). Claim view becomes the evidence packet; Recap folds into Rough Edges |
| **Tests** | 79 unit, 24 Worker (Miniflare), 20 e2e (axe, console-clean), Lighthouse 100 | **Keep all gates.** Every v1 test that still applies stays green |
| **CI/deploy** | GitHub Actions gates → Pages → live smoke test; Worker on Cloudflare | **Keep.** Add eval gate in M7 |

Not carried over: the auttomat theme, Inter / Inter Tight / JetBrains Mono, the dark toggle (see decision D4).

## 2. Backend stack

**Recommendation: stay on Cloudflare (Worker + D1 + KV). Do not move to Vercel + Supabase.**

- The Worker, D1 and KV are already deployed and tested, all on the free tier. A move adds work and a second account to log into, and gains nothing for the demo.
- LLM calls are network waits, not CPU, so the Worker's free CPU limit is not a problem for single agent runs. Long jobs (nightly batch, weekly report) run from the existing cron trigger and write their result to D1.
- One deployable: static frontend on GitHub Pages (URL unchanged) plus the one Worker. `DEMO_MODE` makes the frontend work with no Worker at all.
- Free-tier hard limits to design around: Workers 100k requests/day, D1 5M reads / 100k writes per day, KV 1k writes/day. Traces are batched into one D1 write per run.

Dependencies stay minimal. The mock MCP server is a small JSON-RPC handler (`initialize`, `tools/list`, `tools/call`) on `POST /mcp`, not the full SDK. The harness is about 150 lines. No agent framework.

## 3. Design: old theme to RapidEye tokens

One file, `src/styles/tokens.css` (CSS variables), the only place with colour, font and radius values. A grep gate in M7 enforces it.

| v1 token | v2 token | Note |
|---|---|---|
| `--brand #1b17ff` | `--brand #6F9ABF` (hover `#5A87AE`, deep `#4E7398`) | Muted steel blue replaces electric blue |
| `--bg #f6f6fd` | `--surface-1 #F0F4F8` bands, `--bg #FFFFFF` cards | Sidebar on surface-1, content on white |
| `--ink #0b0b1f` | `--ink #0A0E27` | |
| `--ink-2`, `--ink-3` | `--text-secondary #475569`, `--text-muted #64748B` | |
| `--line` | `--border #EEEFF2`, `--border-2 #E2E8EF` | 1px hairlines |
| `--ok / --warn / --bad` | `--success #3F7A4F`, `--warning #F59E0B`, `--danger #EF4444` (text `#B45454`) | Semantic colour only as small badges, borders, dots |
| `--radius 20px` / `12px` | 16-20px panels, 9-12px cards/inputs, **10px buttons**, 999px pills | |
| blue-tinted card shadow, gradients | `0 2px 8px rgba(0,0,0,.05)`; **no gradients** | |
| Inter Tight 700 headings | **Satoshi 400**, -0.035em at 51px, -0.03em at 36px | Light headings are the signature |
| uppercase blue labels | 10-12px uppercase, 600, +0.04em, `--text-subtle` | |

### Contrast problem in the spec (needs your call, D3)

The Lighthouse and axe gates (accessibility ≥ 0.9, zero axe violations) are part of v1 and I want to keep them. Computed on white:

| Pairing from the spec | Contrast | WCAG AA needs |
|---|---|---|
| White text on `--brand #6F9ABF` (primary button) | **2.98:1** | 4.5:1 |
| `--text-subtle #94A3B8` meta text, captions, axis labels | **2.57:1** | 4.5:1 |
| `--warning #F59E0B` as text | ~2.1:1 | 4.5:1 |
| `--brand-deep #4E7398` on white | 4.98:1 | passes |
| `--text-muted #64748B` on white | 4.76:1 | passes |
| `--ink` on `--brand` | ~6.5:1 | passes |

Proposed minimal deviation, keeping the look: primary buttons use `--ink` text on `--brand` (or `--brand-deep` background with white text); any text that must be read uses `--text-muted` or darker; `--text-subtle` and `--warning` stay for borders, dots, icons and non-text marks. Everything else follows the spec exactly.

Font: Satoshi is free for commercial use from Fontshare. v1 had a "no CDN, self-hosted fonts" rule. I will **self-host** the three weights in the repo, but I need to download the files from Fontshare, so I will ask you before doing that (decision D5).

## 4. Architecture (the diagram goes in `ARCHITECTURE.md` in M1)

```
 mock RapidEye MCP server (POST /mcp, mirrors public API)
   tools: list_accounts, list_inspections, get_findings,
          get_checklist_results, create_task (dry run), get_baseline_coverage
        │            ▲ webhooks (Standard Webhooks HMAC, existing)
        ▼            │
   ingest → D1 store ──► deterministic core (pure TS, unit-tested)
                          FAR, health score, priority, claim clock,
                          rollout stages, recipes, renewal alerts
                              │
                        orchestrator (deterministic routing)
                   ┌──────────┼───────────┐
             Triage Agent  Coaching Agent  Insights Agent
             (fast model)  (draft model)   (reasoning model)
                   └── shared harness: prompt, typed tools, context budget,
                       max steps, retry, schema validate + 1 repair, replay
                              │ LLMProvider { generate, generateJSON, embed }
                       Groq adapter · Gemini adapter (+ Workers AI fallback, D5)
                              │
   Support Copilot + Insights use agentic RAG (hybrid BM25 + Gemini embeddings)
                              │
   traces, approvals, evals ──► D1 ──► UI: Portfolio · Account · Rough Edges ·
                                       Support Copilot · Ops · Evals
```

Trust boundaries: finding text, cleaner transcripts and ticket text are untrusted data and are never placed in the instruction part of a prompt. The MCP server is read-only by default. Every write is a dry run until a person approves. Tenant isolation is enforced in the tool layer (`account_id` is injected by the orchestrator, never taken from model output). Cleaner phone/email never enter a prompt, only first name + ID.

### Where I will use an LLM, and where I will not

| Piece | Mechanism |
|---|---|
| FAR, health score, priority score, claim clock, rollout stage, recipe conditions, renewal alert | **Plain code** with unit tests |
| Grouping repeat findings, the one-line "why it matters" | Triage Agent, one `generateJSON` call per account batch, fast model |
| Behaviour-vs-product failure classification | Fast model, one call |
| Coaching drafts | Coaching Agent, one call, validated against the account's real checklist steps and failed steps |
| Support Copilot answers | Agentic RAG, bounded to 3 retrieval rounds, must cite |
| Weekly Rough Edges Report | Insights Agent, reasoning model, once a week; counts and ranking are computed in code, the model writes only the evidence summary and proposed fix |

No step needs a free-roaming agent loop. The "agents" are three single-purpose prompts with typed tools, behind one harness.

### Model routing and free-tier handling

Model IDs live in `models.config.ts`, one per role (`fast`, `draft`, `reasoning`, `judge`, `embed`). **I will check the current Groq and Gemini model IDs and free-tier limits from their docs at the start of M2**, not from memory. v1 currently uses `llama-3.1-8b-instant` (Groq) and `gemini-3.5-flash-lite` (Gemini). A token-bucket limiter, 429 backoff, cross-provider fallback and input-hash result cache wrap every call. The Ops tab shows tokens, requests, free-tier quota used, and the cost the same run would have at paid list prices.

## 5. Data and DEMO_MODE

- Extend the v1 generator; stay deterministic and synthetic. 6 accounts (40-500 homes) with invented names, never RapidEye's real customers. The four stories from the brief are planted: at-risk (Lakeside: health 52, FAR 28%), healthy with claim clock at day 9 of 14, stalled rollout at baseline coverage, and the low-bandwidth upload failure across 3 accounts / 140 homes.
- New entities: findings gain `status` + dismiss reason, `est_cost`, `claimable`; plus `support_tickets`, `customer_requests`, `agent_traces`, `eval_runs`, `approvals`.
- Knowledge base: 10-15 runbook docs I write myself, plus a short own-words changelog summary.
- **DEMO_MODE** replays recorded agent traces committed as JSON. The live Pages site works with no key, no Worker and no network. Recording needs real model output, which needs your keys (D2).

## 6. Milestones, PRs, and what changes in CI

| PR | Scope | Gate additions |
|---|---|---|
| M0 | This plan | none |
| M1 | Tokens + Satoshi, base components, extended seed, mock MCP server, FAR + health with unit tests, Portfolio | unit tests for FAR/health; axe + Lighthouse stay |
| M2 | Triage Queue, claim clock, evidence packet, Triage Agent, `LLMProvider` + limiter | triage evals (ranking agreement, grouping precision/recall) |
| M3 | Harness, orchestrator, Coaching Agent, approvals, guardrails | coaching evals, injection tests |
| M4 | Traces, Ops tab, cost/latency, caching, DEMO_MODE | replay determinism test |
| M5 | Agentic RAG Support Copilot + Insights Agent | RAG evals (groundedness, citations, "I don't know") |
| M6 | Rollout Tracker + 3 recipes | recipe unit tests |
| M7 | CI eval gate, deploy, docs, design QA | threshold gate, hard-coded-value grep, 375px + 1280px checks |

One branch and PR per milestone, squash-merge on green only. **The CI eval gate runs on recorded outputs (replay) plus deterministic checks**, so CI needs no API keys and is never flaky. Live-model evals run manually with a `workflow_dispatch` job or locally, and results are saved to `EVALS.md`.

## 7. Decisions I need from you before M1

| # | Decision | My recommendation |
|---|---|---|
| **D1** | Backend: Cloudflare Worker (stay) or Vercel + Supabase | **Stay on Cloudflare** (section 2) |
| **D2** | Keys: live LLM runs need `GROQ_API_KEY` and `GEMINI_API_KEY` as Worker secrets that **you** set (I will never handle keys). Without them, nothing can be recorded for DEMO_MODE | Set both before M2. Please also rotate the Groq key that was pasted in chat earlier |
| **D3** | Contrast fixes in section 3 (ink-on-brand buttons, muted text instead of subtle) | **Approve**, so the a11y gates stay |
| **D4** | Drop the dark-mode toggle (the spec only defines light tokens, and RapidEye's product is light) | **Drop it** |
| **D5** | (a) Allow me to download the Satoshi files from Fontshare and self-host them. (b) Keep Workers AI (free, already working) as a third fallback beside Groq and Gemini, which your brief doesn't list | **Yes to both**. It lets recordings and CI smoke work before your keys are set |
| **D6** | v1 features: confirm I may fold Alerts into Triage, Claim into the evidence packet, Recap into Rough Edges, and remove the standalone Home view | **Confirm** (nothing is lost, only moved) |

## 8. Risks and honest limits

- This is eight PRs of work. Each is demoable alone, so you can stop after any of them with a working product.
- Free-tier quotas can throttle live use; DEMO_MODE, caching and fallbacks exist for this reason.
- Model outputs vary. Evals use thresholds, not exact matches, and the CI gate uses recorded outputs.
- The Support Copilot knowledge base is my own writing and a summary of public docs, not RapidEye internals. The UI will say so.
- The spec's FAR and false-positive-rate inputs are synthetic. Nothing here claims real RapidEye numbers.
