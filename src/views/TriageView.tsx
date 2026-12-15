import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, Kpi, TableWrap, type BadgeTone } from '../components/kit';
import { CLAIM_WINDOW_DAYS } from '../lib/analytics';
import { DEMO_MODE, localDeps, toTriageLines } from '../lib/agentClient';
import { fetchTriageLines, type TriageLines } from '../lib/api';
import { orchestrate } from '../lib/orchestrator';
import { farForAccount, farOf } from '../lib/far';
import { openFindingCount, todaysTen, TRIAGE, type TriageGroup } from '../lib/triage';
import type { DismissReason } from '../lib/types';
import { href } from '../state/router';
import { useDemo } from '../state/store';
import { NotFoundView } from './NotFoundView';

const DISMISS_REASONS: { value: DismissReason; label: string }[] = [
  { value: 'normal_for_home', label: 'Normal for this home' },
  { value: 'too_minor', label: 'Too minor, or home not ready' },
  { value: 'other', label: 'Other' },
];

const SEV_TONE: Record<TriageGroup['severity'], BadgeTone> = { MAJOR: 'critical', MODERATE: 'moderate', MINOR: 'minor' };

const PART_LABEL: [keyof TriageGroup['breakdown'], string][] = [
  ['severity', 'Severity'],
  ['money', 'Estimated cost'],
  ['claim', 'Claim clock'],
  ['repeat', 'Repeat findings'],
  ['recency', 'Recency'],
  ['context', 'Account context'],
];

function usd(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

function sourceLabel(lines: TriageLines | null, loading: boolean): { text: string; tone: BadgeTone } {
  if (loading) return { text: 'Writing notes…', tone: 'neutral' };
  if (!lines || lines.source === 'template' || lines.llmLines === 0) return { text: 'Notes: built-in template', tone: 'neutral' };
  const name = lines.source === 'groq' ? 'Groq' : lines.source === 'gemini' ? 'Gemini' : lines.source === 'workers-ai' ? 'Workers AI' : lines.source;
  return { text: `Notes: ${name}${lines.cached ? ' (cached)' : ''}`, tone: 'info' };
}

export function TriageView({ id }: { id?: string }) {
  const { ds, act, addTrace } = useDemo();
  const [snapshot] = useState(ds);
  const account = id ? ds.accounts.find((a) => a.id === id) : undefined;
  // Lines are keyed by the scope they were fetched for, so switching accounts shows "loading" without a setState in the effect.
  const scope = id ?? 'all';
  const [fetched, setFetched] = useState<{ scope: string; lines: TriageLines | null } | null>(null);
  const loading = fetched?.scope !== scope;
  const lines = loading ? null : fetched.lines;
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');

  useEffect(() => {
    let live = true;
    void (async () => {
      // The same orchestrator the Worker runs, here in the browser: replays recorded replies in demo mode, otherwise template lines.
      const local = await orchestrate(snapshot, { type: 'triage', accountId: id }, localDeps());
      addTrace(local.trace);
      const remote = DEMO_MODE && toTriageLines(local.result) ? null : await fetchTriageLines(id);
      if (live) setFetched({ scope, lines: remote ?? toTriageLines(local.result) });
    })();
    return () => {
      live = false;
    };
  }, [id, scope, snapshot, addTrace]);

  const groups = useMemo(() => todaysTen(ds, id), [ds, id]);
  const open = useMemo(() => openFindingCount(ds, id), [ds, id]);

  // A model-written line is shown only if the group still matches what the Worker saw (same size, same cost).
  const serverLine = useMemo(() => new Map((lines?.lines ?? []).map((l) => [l.id, l])), [lines]);
  const whyFor = (g: TriageGroup): string => {
    const l = serverLine.get(g.id);
    return l && l.count === g.count && l.cost === Math.round(g.estimatedCost) && lines && lines.source !== 'template' ? l.why : g.why;
  };

  const far = useMemo(() => (id ? farForAccount(ds, id, 0, 13) : farOf(ds.findings.filter((f) => f.detectedDaysAgo <= 13))), [ds, id]);
  const claimable = useMemo(() => groups.filter((g) => g.claimDaysLeft !== null).sort((a, b) => (a.claimDaysLeft ?? 99) - (b.claimDaysLeft ?? 99)), [groups]);

  if (id && !account) return <NotFoundView what="This account" />;

  const src = sourceLabel(lines, loading);
  const heading = account ? `${account.name}: ${open} open findings, cut to the ${groups.length} that matter` : `${open} open findings across ${ds.accounts.length} accounts, cut to the ${groups.length} that matter`;

  const doAct = (g: TriageGroup, status: 'accepted' | 'task_created' | 'claimed' | 'dismissed', reason?: DismissReason) => {
    act(g.findingIds, status, reason);
    setDismissing(null);
    const verb = status === 'accepted' ? 'Accepted' : status === 'task_created' ? 'Task created (dry run)' : status === 'claimed' ? 'Marked as claimed' : 'Dismissed';
    setAnnounce(`${verb}: ${g.propertyName}, ${g.room}. The findings actioned rate went up.`);
  };

  return (
    <>
      {account && (
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href={href({ name: 'account', id: account.id })}>← {account.name}</a>
        </nav>
      )}
      <div className="page-head">
        <div>
          <span className="label">Triage queue · Today&apos;s {TRIAGE.topN}</span>
          <h1>{heading}</h1>
          <p>
            Ranked by severity, estimated cost, how close the {CLAIM_WINDOW_DAYS}-day claim window is to closing, repeats in the same room, and account context. Every action counts toward the findings actioned
            rate.
          </p>
        </div>
        <Badge tone={src.tone} title="Where the one-line notes come from. Ranking is always plain code.">
          <span data-testid="triage-source">{src.text}</span>
        </Badge>
      </div>

      <section className="grid grid-kpi" aria-label="Triage summary">
        <Kpi label="Open findings" value={open} note={`last ${TRIAGE.maxAgeDays} days, not yet actioned`} testId="triage-open" />
        <Kpi label="In today's list" value={groups.length} note={`${groups.reduce((s, g) => s + g.count, 0)} findings, grouped by home and room`} testId="triage-shown" />
        <Kpi label="Findings actioned rate" value={far.delivered > 0 ? `${Math.round(far.far * 100)}%` : '—'} note={`${far.actioned} of ${far.delivered}, last 14 days`} tone={far.delivered > 0 && far.far < 0.5 ? 'danger' : undefined} testId="triage-far" />
        <Kpi label="Claim clocks running" value={claimable.length} note={claimable[0] ? `soonest closes in ${claimable[0].claimDaysLeft} ${claimable[0].claimDaysLeft === 1 ? 'day' : 'days'}` : 'none open'} tone={claimable.some((g) => (g.claimDaysLeft ?? 99) <= 3) ? 'warning' : undefined} testId="triage-claims" />
      </section>

      <p className="sr-only" role="status" aria-live="polite" data-testid="triage-status">
        {announce}
      </p>

      <Card label="Queue" title="Today's 10" sub="Open a row's score to see why it ranks there" flush>
        {groups.length === 0 ? (
          <p className="empty" data-testid="triage-empty">
            Nothing open. Every recent finding has been actioned.
          </p>
        ) : (
          <TableWrap label="Triage queue">
            <table data-testid="triage-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Finding</th>
                  <th scope="col">Why it matters</th>
                  <th scope="col" className="num">
                    Est. cost
                  </th>
                  <th scope="col">Claim clock</th>
                  <th scope="col">Decide</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g, i) => (
                  <tr key={g.id} data-group={g.id} data-account={g.accountId}>
                    <td className="num">{i + 1}</td>
                    <td>
                      <div className="stack" style={{ gap: 4 }}>
                        <strong>{g.propertyName}</strong>
                        <span className="muted">
                          {g.room} · {g.category.replace('_', ' ')}
                          {g.count > 1 ? ` · ${g.count} findings` : ''}
                        </span>
                        <span>
                          <Badge tone={SEV_TONE[g.severity]}>{g.severity.toLowerCase()}</Badge>
                        </span>
                        {!id && <a href={href({ name: 'triage', id: g.accountId })}>{g.accountName}</a>}
                      </div>
                    </td>
                    <td className="why-cell">
                      <span data-testid="triage-why">{whyFor(g)}</span>
                      <details className="why-score">
                        <summary>
                          Priority <span data-testid="triage-priority">{g.priority.toFixed(1)}</span>
                        </summary>
                        <dl>
                          {PART_LABEL.map(([k, label]) => (
                            <div key={k}>
                              <dt>{label}</dt>
                              <dd>{g.breakdown[k].toFixed(1)}</dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    </td>
                    <td className="num">{usd(g.estimatedCost)}</td>
                    <td>
                      {g.claimDaysLeft !== null ? (
                        <div className="stack" style={{ gap: 4 }}>
                          <Badge tone={g.claimDaysLeft <= 3 ? 'critical' : g.claimDaysLeft <= 7 ? 'moderate' : 'info'}>
                            Day {CLAIM_WINDOW_DAYS - g.claimDaysLeft} of {CLAIM_WINDOW_DAYS}
                          </Badge>
                          <a href={href({ name: 'claim', id: g.accountId, findingId: g.leadFindingId })}>Evidence packet</a>
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {dismissing === g.id ? (
                        <div className="stack" style={{ gap: 6 }}>
                          <label className="sr-only" htmlFor={`why-${g.id}`}>
                            Dismiss reason for {g.propertyName}
                          </label>
                          <select id={`why-${g.id}`} defaultValue="" onChange={(e) => e.target.value && doAct(g, 'dismissed', e.target.value as DismissReason)}>
                            <option value="" disabled>
                              Reason…
                            </option>
                            {DISMISS_REASONS.map((r) => (
                              <option key={r.value} value={r.value}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                          <Button size="sm" variant="ghost" onClick={() => setDismissing(null)}>
                            Cancel
                          </Button>
                        </div>
                      ) : (
                        <div className="row-actions">
                          <Button size="sm" variant="primary" onClick={() => doAct(g, g.claimable ? 'claimed' : 'accepted')} aria-label={`${g.claimable ? 'Mark claimed' : 'Accept'}: ${g.propertyName}, ${g.room}`}>
                            {g.claimable ? 'Mark claimed' : 'Accept'}
                          </Button>
                          <Button size="sm" onClick={() => doAct(g, 'task_created')} aria-label={`Create task: ${g.propertyName}, ${g.room}`}>
                            Create task
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setDismissing(g.id)} aria-label={`Dismiss: ${g.propertyName}, ${g.room}`}>
                            Dismiss
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>
      <p className="muted note">Create task is a dry run: the mock RapidEye MCP server returns what it would create and changes nothing. Decisions here are kept in this browser session only.</p>
    </>
  );
}
