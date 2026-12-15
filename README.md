# Turnover Pulse: the FDE command center

**An operating console for a forward-deployed engineer at an AI inspection company.** It shows which customer accounts are healthy and which are at risk, ranks what to fix first, drafts the fix, and keeps a person in the loop for everything that would leave the building.

**Live:** https://aiwithsubh.github.io/turnover-pulse-v2/

> **Unofficial concept built on RapidEye's public API docs. All accounts and data are synthetic.**
> Prototype by Subhadeep Bhattacharjee. Not affiliated with RapidEye. No RapidEye logo or branding is used, and none of the data is real. The support knowledge base mixes my summaries of RapidEye's public partner guide (each cited by section) with my own playbook advice (labelled); neither is RapidEye's internal documentation.

![Portfolio](docs/screenshot-home.png)

## The one number

Every module exists to move **findings actioned rate (FAR)**: findings someone accepted, turned into a task or claim, or dismissed with a reason, divided by findings delivered. A finding nobody acts on is the failure this product has to prevent.

## What is in it

| Page | What it does | Where the model is used |
|---|---|---|
| **Portfolio** | Six accounts ranked by risk, FAR, health score, trend, renewal date | none |
| **Triage queue** | Findings grouped by home, room and category, ranked by a transparent score (severity, money, claim urgency, repeats, recency, account context) | writes the one-line "why" per group; the ranking is code |
| **Cleaner coaching** | Who needs coaching, how firmly, and a drafted note in their language citing the steps they missed; approve, edit or reject | writes the note; a template covers every failure |
| **Support Copilot** | Answers support questions from RapidEye's public guide (fetched live by the Worker) and an account's own data, with citations and a real "I don't know" | writes the answer from retrieved passages; quoted passages if it breaks a rule |
| **Rough Edges** | Every customer request tagged one-off or many-customer; many-customer problems ranked with a proposed fix | writes the wording; counting and ranking are code |
| **Rollout Tracker** | Six stages with measured exit criteria, stalled detection, next action, Day-14 go/no-go | none |
| **Recipes** | Event, condition, actions: a dry-run PMS task, claim packet, owner and cleaner drafts. All need approval | cleaner message via the Coaching Agent |
| **Ops** | Every agent run traced: provider, tokens, latency, fallbacks, injections caught, cost at paid list prices | none |
| Claim packet, webhook demo | Day X of 14 evidence packet; signed webhook with replay and tamper checks | none |

## How the AI is kept honest

- **The model never decides the ranking, the counts or the stage.** Those are plain code. A model only writes words.
- **Every model reply is schema-checked and its numbers are checked against the data it was given.** A reply that invents a number, cites something it was not shown, leaks a phone number or email, contains a URL or markup, threatens a cleaner's pay or job, or is in the wrong language is thrown away and replaced by a deterministic template.
- **Untrusted text** (finding descriptions, cleaner names, customer questions) is masked for personal details, scanned for instructions, and sent only inside a data block. If it looks like an instruction, no model sees that run.
- **The orchestrator**, not the model, fixes which account's data is used, and each agent has its own tool allowlist.
- **Nothing is sent or written.** The PMS write is a dry run; every message is a draft that a person approves, edits or rejects, and the decision is logged.
- **Free only.** Groq, then Gemini, then Workers AI, each on a free tier. No paid API, no card. If all fail, the app still works from templates.

Details: [ARCHITECTURE.md](ARCHITECTURE.md). Measured results and what went wrong while tuning: [EVALS.md](EVALS.md). Latest gate results: [TEST_REPORT.md](TEST_REPORT.md).

## Health score

Last 14 days, every ratio guarded against divide-by-zero.

| Part | Weight |
|---|---|
| Inspection coverage | 25% |
| Recording success | 20% |
| Checklist completion | 15% |
| Report delivery | 10% |
| Findings actioned (FAR) | 20% |
| False positives (dismissal rate, 25% or more scores zero) | 10% |

Bands: **healthy 80 or more**, **watch 60 to 79**, **at risk under 60**.

## Run it locally

```bash
npm ci
```

```bash
npm run dev
```

Open http://localhost:5173/turnover-pulse-v2/. Every quality gate (types, lint, unit tests, evals, Worker tests, build, end-to-end with accessibility checks):

```bash
npm run gates
```

The evals alone, with their scores printed:

```bash
npx vitest run tests/evals --silent=false
```

### Optional: the Cloudflare Worker (live models)

The app works without it. With it, the agents use real free-tier models.

```bash
npx wrangler login
npx wrangler d1 execute turnover-pulse --remote --file worker/schema.sql --config worker/wrangler.toml
npx wrangler secret put GROQ_API_KEY --config worker/wrangler.toml
npx wrangler secret put GEMINI_API_KEY --config worker/wrangler.toml
npm run worker:deploy
```

Keys are set only as Worker secrets and never go in the repo (`.env.example` lists the names).

### Recorded demo mode

To make a demo repeatable with no network, record real replies once from your own shell and commit the file:

```bash
GROQ_API_KEY=... GEMINI_API_KEY=... npm run record
```

This writes `src/data/recorded-runs.json`. When it is non-empty the app replays those replies through the same guardrails and shows "Demo replay". The committed file was recorded on 2026-12-15 (22 real replies; see TEST_REPORT.md). Re-record after changing a prompt or the knowledge base, or the replay falls back to templates for what changed.

## Why it costs nothing

| Piece | Service | Why it can't charge |
|---|---|---|
| Hosting, CI | GitHub Pages and Actions, public repo | Free for public repositories |
| Backend | Cloudflare Workers Free, D1, KV | No card attached. Over a limit, requests fail; they are never billed |
| Models | Groq free tier, Gemini free tier, Workers AI free allocation | Keys without billing |
| Guard rails | Worker | Per-IP and daily caps, then templates. Valid replies are cached |

No analytics, no external images, no runtime third-party requests from the page.

## Repo map

| Path | What it is |
|---|---|
| `src/lib/` | Plain logic: data generator, score, FAR, triage, coaching, retrieval, rollout, recipes, harness, orchestrator, cost and traces |
| `src/lib/agents/`, `src/lib/llm/` | The four agents, the provider chain, limiter, cache, record and replay |
| `src/views/`, `src/components/`, `src/styles/` | The UI and the design tokens |
| `worker/` | Cloudflare Worker, `schema.sql`, Miniflare tests |
| `tests/unit/`, `tests/evals/`, `tests/e2e/` | Vitest, evals with fixed thresholds, Playwright |
| `PLAN.md`, `ARCHITECTURE.md`, `EVALS.md` | Plan, design, measured results |
| `DEMO_SCRIPT.md` | The five-minute click path and "if something goes wrong" |
