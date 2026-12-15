import { useMemo, useState } from 'react';
import { Badge, Button, Card } from '../components/kit';
import { DEMO_MODE, localDeps } from '../lib/agentClient';
import { fetchRecipe } from '../lib/api';
import { orchestrate, OrchestratorError } from '../lib/orchestrator';
import { matchRecipes, RECIPES, type Action, type Match } from '../lib/recipes';
import { useDemo } from '../state/store';

type Decision = 'approved' | 'rejected';

export function RecipesView() {
  const { ds, addTrace, decide } = useDemo();
  const [accountId, setAccountId] = useState('lakeside');
  const matches = useMemo(() => matchRecipes(ds, accountId), [ds, accountId]);
  const [open, setOpen] = useState<{ match: Match; actions: Action[]; busy: boolean } | null>(null);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [error, setError] = useState('');

  const run = async (m: Match) => {
    setError('');
    setOpen({ match: m, actions: [], busy: true });
    try {
      const out = await orchestrate(ds, { type: 'recipe', recipeId: m.recipeId, accountId: m.accountId, subjectId: m.subjectId }, localDeps());
      addTrace(out.trace);
      setOpen({ match: m, actions: out.actions, busy: false });
      if (!DEMO_MODE || out.actions.some((a) => a.kind === 'cleaner_note' && a.source === 'template')) {
        const remote = await fetchRecipe(m.recipeId, m.accountId, m.subjectId);
        if (remote) setOpen((cur) => (cur && cur.match.subjectId === m.subjectId ? { ...cur, actions: remote.actions } : cur));
      }
    } catch (e) {
      setOpen(null);
      setError(e instanceof OrchestratorError ? `Not run: ${e.message}.` : 'Something went wrong running this recipe.');
    }
  };

  const decideOn = (a: Action, d: Decision) => {
    if (!open) return;
    decide({ accountId, cleanerId: open.match.subjectId, cleanerName: a.title, action: d === 'approved' ? 'approved' : 'rejected', original: a.body, final: a.body, source: a.source });
    setDecisions((cur) => ({ ...cur, [`${open.match.subjectId}:${a.kind}`]: d }));
  };

  return (
    <>
      <div className="page-head">
        <div>
          <span className="label">Recipes</span>
          <h1>Three event-to-action recipes, nothing sent without a person</h1>
          <p>
            A recipe is an event, a condition and a list of actions. The orchestrator re-checks the condition itself. Every action is a dry run or a draft: the PMS write is simulated, the messages are drafts, and each needs an approval before
            anything would leave.
          </p>
        </div>
      </div>

      <section className="grid" aria-label="Recipe definitions" style={{ gap: 12 }}>
        {RECIPES.map((r) => (
          <Card key={r.id} label={r.event} title={r.when} sub="Then">
            <ol className="criteria" data-testid={`recipe-${r.id}`}>
              {r.does.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ol>
          </Card>
        ))}
      </section>

      <Card label="Try it" title="Events in this account that would fire a recipe">
        <div className="row-actions" style={{ marginBottom: 12 }}>
          <label className="sr-only" htmlFor="rcp-acct">Account</label>
          <select id="rcp-acct" value={accountId} onChange={(e) => { setAccountId(e.target.value); setOpen(null); }}>
            {ds.accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </div>
        {matches.length === 0 ? (
          <p className="empty" data-testid="recipe-none">No event in this account matches a recipe right now.</p>
        ) : (
          <ul className="source-list" data-testid="recipe-matches">
            {matches.map((m) => (
              <li key={`${m.recipeId}:${m.subjectId}`} className="row-actions" style={{ justifyContent: 'space-between' }}>
                <span>
                  <Badge tone="outline">{RECIPES.find((r) => r.id === m.recipeId)!.event}</Badge> {m.label}
                </span>
                <Button size="sm" onClick={() => void run(m)} aria-label={`Run recipe for ${m.label}`}>
                  Run recipe
                </Button>
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert" className="muted">{error}</p>}
      </Card>

      {open && (
        <Card label="Result" title={open.busy ? 'Running…' : open.match.label} className="draft-card">
          <p className="note" data-testid="recipe-banner">Nothing has been sent or written. Each item below is a dry run or a draft.</p>
          <div className="stack" style={{ gap: 16 }}>
            {open.actions.map((a) => {
              const key = `${open.match.subjectId}:${a.kind}`;
              return (
                <section key={a.kind} aria-label={a.title} data-testid="recipe-action" data-kind={a.kind} data-status={a.status}>
                  <div className="row-actions">
                    <h3>{a.title}</h3>
                    <Badge tone={a.status === 'dry_run' ? 'info' : 'neutral'}>{a.status === 'dry_run' ? 'Dry run' : 'Draft'}</Badge>
                    <span className="muted">To: {a.target}</span>
                    <span className="muted">Written by: {a.source === 'tool' ? 'tool (dry run)' : a.source === 'template' ? 'built-in template' : a.source}</span>
                  </div>
                  <pre className="code" style={{ whiteSpace: 'pre-wrap' }}>{a.body}</pre>
                  {decisions[key] ? (
                    <p role="status" data-testid="recipe-decision">{decisions[key] === 'approved' ? 'Approved. Logged; nothing was sent.' : 'Rejected. Logged.'}</p>
                  ) : (
                    <div className="row-actions">
                      <Button variant="primary" size="sm" onClick={() => decideOn(a, 'approved')}>Approve</Button>
                      <Button size="sm" onClick={() => decideOn(a, 'rejected')}>Reject</Button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </Card>
      )}
    </>
  );
}
