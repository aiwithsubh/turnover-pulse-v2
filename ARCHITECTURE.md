# Architecture

Turnover Pulse v2 is the FDE's command center for the layer between RapidEye and each customer. This file describes what exists now (M1) and what the later milestones add. Everything runs on synthetic data and is not an official RapidEye product.

## One deployable app

- **Frontend**: React 19 + Vite, static, on GitHub Pages. It works with no backend at all.
- **Backend**: one Cloudflare Worker (D1 + KV), free tier. Optional: the frontend falls back to in-browser logic if it is unreachable or offline.
- **No third-party runtime dependencies**: Satoshi is self-hosted, no CDN, no analytics.

## Data flow

```
 mock RapidEye MCP server  (POST /mcp on the Worker; the same code runs in-process in the browser)
   tools: list_accounts · list_inspections · get_findings · get_checklist_results
          get_baseline_coverage · create_task (dry run only)
        │                          ▲
        ▼                          │ signed webhooks (Standard Webhooks, HMAC-SHA256, 300 s window, dedupe)
   seeded synthetic dataset ──► deterministic core (pure TypeScript, unit-tested)
                                  FAR · health score · claim clock · alert rules
                                         │
                                         ▼
                                  UI: Portfolio · Account (M1)
                  (later) orchestrator → Triage / Coaching / Insights agents → shared harness → LLMProvider
```

M2 onward adds the orchestrator, three single-purpose agents, a shared harness and the `LLMProvider` interface (Groq and Gemini on free tiers, Workers AI as a third fallback). See `PLAN.md` section 4.

## M2: Triage Queue and the first agent

- `src/lib/triage.ts` (plain code): priority score = severity + estimated cost + claim-window urgency + repeats + recency + account context, grouped by home, room and category. "Today's 10" is the top ten groups. Each row shows its score breakdown.
- `src/lib/llm/`: `LLMProvider` interface, a token-bucket limiter, an input-hash cache, and `generateJSON`, which walks Groq, then Gemini, then Workers AI. A 429 moves on at once, a 5xx retries once, and a reply is returned only if it parses and passes the caller's validator. Model IDs are in `models.config.ts`, one per role.
- `src/lib/agents/triage.ts`: the Triage Agent rewrites each group's one-liner. Finding text is sanitised and sent only inside a JSON data block. Each line must name the property, use only numbers from that group's facts, and contain no URL, markup or instruction echo, or the template line is shown instead.
- `POST /agents/triage` on the Worker derives the groups itself, so the browser never chooses which findings or tenant the model sees. It is rate-limited per IP and capped per day.
- Decisions made in the queue (accept, create task, mark claimed, dismiss with a reason) update the dataset in the browser and move FAR.

## M3: Harness, orchestrator, Coaching Agent

- `src/lib/harness.ts` (plain code): masks emails and phones, scans untrusted text for injection patterns, drops anything that trips it, and records a trace (steps, latency, tokens, provider, injections caught) under a step budget.
- `src/lib/orchestrator.ts`: decides which agent runs and injects the account id itself. Each agent has its own tool allowlist. A cleaner from another account is refused. If a name, account or step label looks like an instruction, no model sees that run and the template is used.
- `src/lib/coaching.ts`: who needs coaching and how firmly (polite, firm, direct by repeat count), and whether a failure is behaviour (too short: goes to the property manager) or product (pipeline failures: goes to Rough Edges). This classification is a rule, not a model call.
- `src/lib/agents/coaching.ts`: writes one note in the cleaner's language, citing steps from that account's checklist. Only a first name reaches the prompt. A reply with a threat about pay or the job, PII, a URL, a made-up step or number, the wrong language, or no cited step is replaced by a template.
- Approvals: every draft is approved, edited and approved, or rejected by a person. The decision and the original text are logged. Nothing is sent.
- `POST /agents/coach` on the Worker; both agent routes now run through the orchestrator and return a trace.

## M4: Observability, cost, DEMO_MODE

- **Traces**: every orchestrated run yields a trace (steps, provider, model, tokens, latency, fallback, cache, injections caught). The Worker stores one row per run in D1 `agent_traces` (counts and timings only, no finding text or names) and serves the latest 500 at `GET /traces`. The browser keeps its own session traces. Saving is best-effort: a missing table never breaks an agent response.
- **Ops view** (`#/ops`): runs, p50 and p95 latency, template-fallback rate, cache hits, tokens, injections caught, today's quota, and a table by agent, model and account.
- **Cost**: `src/lib/costs.ts` estimates what a run would cost at paid list prices, only for models whose price I read from the provider's own page (Gemini). Groq models show n/a rather than a guess. Template and cached runs cost zero. On the free tiers the real bill is $0.
- **DEMO_MODE**: `src/data/recorded-runs.json` holds raw model replies keyed by a hash of the request. When it is non-empty the app replays them through the same orchestrator, guards and validators, with no network. It is empty today, because recording needs real keys. To record: set `GROQ_API_KEY` and/or `GEMINI_API_KEY` in your own shell and run `npm run record`, review the file, commit it.
- **Local agent runs**: triage and coaching now run the orchestrator in the browser first (replay or template), then upgrade through the Worker when it is connected and no recordings are pinned.

## M5: Support Copilot and Rough Edges

- **Retrieval** (`src/lib/rag.ts`, plain code): BM25 over 21 entries: 14 are summaries of RapidEye's public partner guide, each naming its section and URL, and 7 are the author's labelled playbook plus per-account fact chunks generated from the account's own data. In the deployed Worker the search also covers RapidEye's whole public guide. The Worker fetches it at run time (`src/lib/guide.ts` chunks it by heading and drops code samples), caches it in memory for 1 hour and in KV for 24 hours, and nothing from it is stored in this repository. Gemini embeddings of the chunks (`src/lib/llm/embed.ts`, free tier, int8 in KV) are built in small paced batches that resume after a rate limit, and `/health` reports `embeddings.state` and progress. Keyword and embedding results are fused (reciprocal-rank fusion). Until the embeddings are ready, or if the guide cannot be fetched, the search falls back to keywords and the bundled summaries. The browser-only build has no guide and no embeddings.
- **Copilot** (`src/lib/agents/copilot.ts`): up to 3 retrieval rounds. Round 2 is a model-written keyword rewrite (must keep a word the person wrote) or, with no model, a synonym expansion judged against the original question. With keyword-only search, thin evidence gives "I don't know" with no answering call. With hybrid search the answering model judges the six passages it is given and may reply with an empty answer, which becomes "I don't know". A model answers from the passages only; citations must be retrieved passages, numbers must appear in a shown passage (a number word counts as its digits), and a reply that breaks a rule gets one repair attempt that names the rule. Quoting the passages is the last resort, and only when the keywords support the question. The reasons a model reply was rejected are returned in `fallbackReasons`.
- **Question guard**: the orchestrator masks PII and refuses to run a model on a question that reads like an instruction. The orchestrator, not the model, decides which account's data to include.
- **Customer requests** (`src/lib/requests.ts`): classified into themes by rules, tagged one-off or many-customer (a theme at 2+ accounts), and ranked by customers then homes. The Insights Agent writes only the summary and fix for each ranked theme, from the counts, with a number check and a template fallback.
- Routes: `POST /agents/copilot`, `POST /agents/insights`. Views: `#/support`, `#/rough-edges`.

## M6: Rollout Tracker and recipes

- **Rollout** (`src/lib/rollout.ts`, plain code): six stages, each with an exit criterion measured from the data (homes synced, 90% baselined, checklist steps verified, 80% coverage plus a claimable catch, day 14 and not at risk). The computed stage is the first unmet one. It is compared with the declared stage, accounts past a stage's target day are flagged stalled, and each gets a named next action and a Day-14 go/no-go summary.
- **Recipes** (`src/lib/recipes.ts`): three event, condition, actions recipes (critical finding, missed checklist steps, claim window closing). The orchestrator re-checks the condition itself, so a caller cannot make a recipe fire on a subject that does not match. Actions are a `create_task` dry run through the mock MCP server, or drafts; every one needs a person's approval and nothing is sent. The cleaner message is written by the Coaching Agent through the same orchestrator.
- `POST /agents/recipe` on the Worker. Views: `#/rollout`, `#/recipes`. The claim packet text is shared with the claim page (`src/lib/claim.ts`).

## The one number: FAR

`FAR = findings accepted, turned into a task or claim, or dismissed with a reason ÷ findings delivered`, per account per week (`src/lib/far.ts`). A finding is un-actioned only while its status is `new`. Every module is built to move this number.

## Health score (0 to 100, under 60 = at risk)

Six measured signals, no trend term (the trend is shown beside the score, not inside it):

| Signal | Weight | Value |
|---|---|---|
| Inspection coverage | 25 | inspections ÷ eligible turnovers |
| Recording success | 20 | 1 − failed ÷ inspections |
| Checklist completion | 15 | verified ÷ (verified + missed) |
| Report delivery | 10 | reports ÷ inspections |
| FAR | 20 | actioned ÷ delivered findings (1 if none delivered) |
| Findings kept | 10 | 1 − dismissal rate ÷ 0.25, clamped to 0..1 |

The same formula lives twice on purpose: TypeScript (`src/lib/score.ts`, used by the app, the Worker and the mock MCP server) and SQL (`account_health_14d` in `worker/schema.sql`, the shape a production database would use). Division is guarded everywhere (`safeRatio`, `NULLIF`).

## Mock RapidEye MCP server

`src/lib/mcp/tools.ts` holds six typed tools and a JSON-RPC 2.0 handler. Field names, enums and cursor pagination follow RapidEye's public API, so pointing the command center at the real MCP server or API later is a transport and config change. Read-only by default. `create_task` returns what it would create and changes nothing; a real write is refused until a person approves (M3).

## Trust boundaries (apply from M2 onward)

- Finding text, cleaner transcripts and ticket text are untrusted data. They never go in the instruction part of a prompt.
- Tenant isolation is enforced in the tool layer: `account_id` is injected by the orchestrator, never taken from model output.
- Cleaner phone and email never reach a prompt; only first name and ID.
- Every outbound message or task needs a person to approve it. Nothing is sent automatically.
- Secrets are Worker secrets only. Nothing is committed.

## Production note

Free LLM tiers may use prompts to improve the provider's models. Our data is synthetic, so that is fine here. With real customer data the plan is the providers' paid or enterprise tiers, which is a config change behind the `LLMProvider` interface.

## Design system

`src/styles/tokens.css` is the only file with colour, font, radius or shadow values. `npm run lint:tokens` fails the build on any literal outside it. Where a measured RapidEye value fails WCAG AA contrast (for example white text on `#6F9ABF`), tokens.css documents the accessible substitute.
