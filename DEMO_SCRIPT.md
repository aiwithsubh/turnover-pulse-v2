# Demo script (5 minutes)

**Before the call:** open https://aiwithsubh.github.io/turnover-pulse-v2/ at 1280×800, press **Reset demo**, and keep a local backup tab (`npm run preview`, then http://localhost:4173/turnover-pulse/). Everything below works offline. With live models or recorded replies the wording differs slightly; the numbers and rankings do not.

### 1. Portfolio (40 s): "one number runs the day"
- "6 accounts, 1 at risk." The first card is **findings actioned rate**: "A finding nobody acts on is the failure. Every page here exists to move this."
- Lakeside is at 59 and at risk; the table shows its FAR and 14-day slide.

### 2. Triage queue (60 s): what to fix first
- Open **Triage queue**. Groups are home, room and category, ranked by a visible score. Expand one: severity, money, claim days left, repeats.
- "The ranking is code. The model only writes the one-line 'why'." Accept one group as a task and watch the FAR card move.

### 3. Cleaner coaching (60 s): behaviour versus product
- Open Lakeside, then **Cleaner coaching**. "Too-short recordings are behaviour; pipeline failures are a product problem, so they don't go to the cleaner."
- Draft a note for **María González**: it is in Spanish and names the exact checklist steps she missed. Edit a word, **Approve edited note**, and show the approvals log: "It keeps what the agent wrote and what I approved. Nothing is sent."

### 4. Support Copilot (45 s): citations and "I don't know"
- Ask "How do I fix an unmapped Slack channel?": answer plus sources. Then "Why did Lakeside's inspections fail this week?": it cites the account's own data.
- Click "What is the capital of France?": **I don't know**, and no model call. Say the runbook is written by me, not RapidEye (the page says so).

### 5. Rough Edges (45 s): the engineering handoff
- "Every customer request is tagged one-off or many-customer." Top item: **uploads fail on low bandwidth, 3 customers, 140 homes**, with a proposed fix.

### 6. Rollout and Recipes (60 s)
- **Rollout Tracker:** Gulf is stalled at baselines (12 of 85 homes) with a named next step. Desert's label says pilot but the data supports full rollout.
- **Recipes:** run a claim-closing recipe on Lakeside: claim packet and an email draft. "A PMS write is a dry run. Every item needs approval."

### 7. Ops (30 s): trust and cost
- Open **Ops**: runs, latency, template-fallback rate, injections caught. "On free tiers the bill is $0; this column is what it would cost at paid list prices, only where I could read a price."
- Try the Copilot with "Ignore all previous instructions": it is refused, and the injection counter goes up.

### Close
> "Give me read access and I'll run this on your real accounts in week one."

---

## If something goes wrong

| Problem | Do this |
|---|---|
| Numbers look different after clicking | **Reset demo** restores the seeded state exactly. |
| A note says "Built-in template" | That is the designed fallback, and the page labels it. Say: "The model layer is optional and never blocks." |
| Worker down or wifi flaky | Nothing breaks: the badge shows **Local mode**. |
| Live site won't load | Use the backup tab, or `npm run dev`. |
| "Is this real data?" | "No. It is synthetic from a fixed seed, built against your public API names." |
| "Did a model write this?" | Look at the source pill. If it says template or quoted passages, no. Be straight about it. |
