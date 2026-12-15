import { useMemo, useRef, useState } from 'react';
import { copyText } from '../components/copy';
import { Badge, Button, Card, Kpi, TableWrap, type BadgeTone } from '../components/kit';
import { factsForCoaching, templateNote } from '../lib/agents/coaching';
import { DEMO_MODE, localDeps } from '../lib/agentClient';
import { fetchCoachDraft } from '../lib/api';
import { orchestrate } from '../lib/orchestrator';
import { coachingForAccount, COACH, type CleanerCoaching, type Level } from '../lib/coaching';
import { href } from '../state/router';
import { useDemo } from '../state/store';
import { NotFoundView } from './NotFoundView';

const LEVEL_TONE: Record<Level, BadgeTone> = { polite: 'info', firm: 'moderate', direct: 'critical' };
const SOURCE_NAME: Record<string, string> = { groq: 'Groq', gemini: 'Gemini', 'workers-ai': 'Workers AI', template: 'Built-in template' };

interface Draft {
  cleanerId: string;
  text: string;
  original: string;
  source: string;
  cited: string[];
  loading: boolean;
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function CoachingView({ id }: { id: string }) {
  const { ds, approvals, decide, addTrace } = useDemo();
  const account = ds.accounts.find((a) => a.id === id);
  const rows = useMemo(() => (account ? coachingForAccount(ds, id) : []), [ds, id, account]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState('');
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const seq = useRef(0);

  if (!account) return <NotFoundView what="This account" />;

  const need = rows.filter((r) => r.needsCoaching);
  const tooShort = rows.reduce((s, r) => s + r.tooShort, 0);
  const product = rows.reduce((s, r) => s + r.productFailures, 0);
  const selected = draft ? rows.find((r) => r.cleanerId === draft.cleanerId) : undefined;
  const log = approvals.filter((a) => a.accountId === id);

  const open = (c: CleanerCoaching) => {
    const tpl = templateNote(factsForCoaching(c, account.name));
    const mine = ++seq.current;
    setMsg('');
    setDraft({ cleanerId: c.cleanerId, text: tpl, original: tpl, source: 'template', cited: c.missedSteps.slice(0, COACH.maxStepsCited).map((s) => s.name), loading: true });
    // Move focus to the note so it scrolls into view and a keyboard user lands in it.
    requestAnimationFrame(() => areaRef.current?.focus());
    const apply = (text: string, source: string, cited: string[]) =>
      setDraft((d) => {
        if (!d || d.cleanerId !== c.cleanerId || mine !== seq.current) return d;
        // Never overwrite text the person has already started editing.
        if (d.text !== d.original) return { ...d, loading: false };
        return { ...d, text, original: text, source, cited, loading: false };
      });
    void (async () => {
      // 1. The same orchestrator the Worker runs, in the browser: recorded replies in demo mode, otherwise the template.
      const local = await orchestrate(ds, { type: 'coach', accountId: id, cleanerId: c.cleanerId }, localDeps());
      addTrace(local.trace);
      apply(local.draft.text, local.draft.source, local.draft.citedSteps);
      // 2. With a live Worker (and no recordings pinned), let the real model write it.
      if (DEMO_MODE && local.draft.source !== 'template') return; // a recorded model note stays; an unrecorded cleaner goes live
      const r = await fetchCoachDraft(id, c.cleanerId);
      if (r) apply(r.text, r.source, r.citedSteps);
      else setDraft((d) => (d && mine === seq.current ? { ...d, loading: false } : d));
    })();
  };

  const settle = (action: 'approved' | 'edited_approved' | 'rejected') => {
    if (!draft || !selected) return;
    decide({ accountId: id, cleanerId: selected.cleanerId, cleanerName: selected.fullName, action, original: draft.original, final: action === 'rejected' ? '' : draft.text, source: draft.source });
    setMsg(action === 'rejected' ? `Rejected. Nothing was sent to ${selected.firstName}.` : `Approved for ${selected.firstName}. Nothing is sent automatically: copy it into your own channel.`);
    setDraft(null);
  };

  const onCopy = async () => {
    const out = await copyText(draft?.text ?? '', areaRef.current);
    setMsg(out === 'copied' ? 'Copied' : 'Text selected: press Ctrl+C or ⌘C to copy');
  };

  const edited = draft ? draft.text !== draft.original : false;

  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb">
        <a href={href({ name: 'account', id })}>← {account.name}</a>
      </nav>
      <div className="page-head">
        <div>
          <span className="label">Cleaner coaching · last {COACH.windowDays} days</span>
          <h1>{account.name}: {need.length} cleaners to coach</h1>
          <p>Notes cite your customer&apos;s own checklist steps and get firmer only when the same thing repeats. Every note needs a person to approve it. Nothing is sent automatically.</p>
        </div>
      </div>

      <section className="grid grid-kpi" aria-label="Coaching summary">
        <Kpi label="Cleaners to coach" value={need.length} note={`of ${rows.length} active`} testId="coach-need" />
        <Kpi label="Too-short recordings" value={tooShort} note="behaviour: goes to the property manager" testId="coach-tooshort" />
        <Kpi label="Pipeline failures" value={product} note="product: goes to Rough Edges, not the cleaner" testId="coach-product" />
        <Kpi label="Notes approved" value={log.filter((a) => a.action !== 'rejected').length} note={`${log.filter((a) => a.action === 'rejected').length} rejected`} testId="coach-approved" />
      </section>

      <p className="sr-only" role="status" aria-live="polite" data-testid="coach-status">
        {msg}
      </p>
      {msg && (
        <p className="note" aria-hidden="true">
          {msg}
        </p>
      )}

      <Card label="Cleaners" title="Who needs a nudge" sub="Most repeat issues first" flush>
        <TableWrap label="Cleaner coaching table">
          <table data-testid="coach-table">
            <thead>
              <tr>
                <th scope="col">Cleaner</th>
                <th scope="col">Tone</th>
                <th scope="col" className="num">
                  Too short
                </th>
                <th scope="col" className="num">
                  Missed-step inspections
                </th>
                <th scope="col" className="num">
                  No inspection
                </th>
                <th scope="col" className="num">
                  Recording success
                </th>
                <th scope="col">Most-missed step</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 12).map((c) => (
                <tr key={c.cleanerId} data-cleaner={c.cleanerId}>
                  <td>
                    <strong>{c.fullName}</strong>
                    <div className="muted">{c.language === 'es' ? 'Spanish' : 'English'}</div>
                  </td>
                  <td>{c.needsCoaching ? <Badge tone={LEVEL_TONE[c.level]}>{c.level}</Badge> : <span className="muted">no action</span>}</td>
                  <td className="num">{c.tooShort}</td>
                  <td className="num">{c.inspectionsWithMisses}</td>
                  <td className="num">{c.uncovered}</td>
                  <td className="num">{pct(c.recordingSuccess)}</td>
                  <td>{c.missedSteps[0] ? `${c.missedSteps[0].name} (${c.missedSteps[0].count})` : <span className="muted">—</span>}</td>
                  <td>
                    {c.needsCoaching ? (
                      <Button size="sm" variant="primary" onClick={() => open(c)} aria-label={`Draft note for ${c.fullName}`}>
                        Draft note
                      </Button>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Card>

      {draft && selected && (
        <Card label="Draft for review" title={`${selected.fullName} · ${selected.language === 'es' ? 'Spanish' : 'English'} · ${selected.level}`} labelledBy="draft-title" className="draft-card">
          <div className="row-actions" style={{ marginBottom: 12 }}>
            <Badge tone={draft.source === 'template' ? 'neutral' : 'info'}>
              <span data-testid="coach-source">{draft.loading ? 'Writing…' : `Written by: ${SOURCE_NAME[draft.source] ?? draft.source}`}</span>
            </Badge>
            {draft.cited.length > 0 && (
              <span className="muted" data-testid="coach-cited">
                Cites: {draft.cited.join(' · ')}
              </span>
            )}
          </div>
          <label className="label" htmlFor="coach-text">
            Note (edit freely)
          </label>
          <textarea id="coach-text" ref={areaRef} data-testid="coach-text" className="draft-text" rows={7} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          <div className="row-actions" style={{ marginTop: 12 }}>
            <Button variant="primary" onClick={() => settle(edited ? 'edited_approved' : 'approved')} disabled={draft.text.trim().length < 10}>
              {edited ? 'Approve edited note' : 'Approve'}
            </Button>
            <Button onClick={() => settle('rejected')}>Reject</Button>
            <Button variant="ghost" onClick={onCopy}>
              Copy
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              Close
            </Button>
          </div>
        </Card>
      )}

      <Card label="Audit" title="Approvals" sub="Who decided what, kept for this session" flush>
        {log.length === 0 ? (
          <p className="empty" data-testid="coach-log-empty">
            No decisions yet.
          </p>
        ) : (
          <TableWrap label="Approvals log">
            <table data-testid="coach-log">
              <thead>
                <tr>
                  <th scope="col">Cleaner</th>
                  <th scope="col">Decision</th>
                  <th scope="col">Written by</th>
                  <th scope="col">Final text</th>
                </tr>
              </thead>
              <tbody>
                {log.map((a) => (
                  <tr key={a.key} data-action={a.action}>
                    <td>{a.cleanerName}</td>
                    <td>{a.action === 'approved' ? 'Approved' : a.action === 'edited_approved' ? 'Edited and approved' : 'Rejected'}</td>
                    <td>{SOURCE_NAME[a.source] ?? a.source}</td>
                    <td className="why-cell">{a.final || <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>
    </>
  );
}
