import { useMemo, useRef, useState } from 'react';
import { copyText } from '../components/copy';
import { EvidenceImage } from '../components/EvidenceImage';
import { formatSeconds } from '../lib/alerts';
import { claimSummary } from '../lib/claim';
import { CLAIM_WINDOW_DAYS, shortDate } from '../lib/analytics';
import { DAY_MS } from '../lib/generator';
import { href } from '../state/router';
import { useDemo } from '../state/store';
import { NotFoundView } from './NotFoundView';

export function ClaimView({ id, findingId }: { id: string; findingId: string }) {
  const { ds } = useDemo();
  const [msg, setMsg] = useState('');
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  const data = useMemo(() => {
    const finding = ds.findings.find((f) => f.id === findingId && f.accountId === id);
    if (!finding) return null;
    const account = ds.accounts.find((a) => a.id === id);
    const prop = ds.properties.find((p) => p.id === finding.propertyId);
    const insp = ds.inspections.find((i) => i.id === finding.inspectionId);
    const turnover = insp ? ds.turnovers.find((t) => t.id === insp.turnoverId) : undefined;
    const res = turnover ? ds.reservations.find((r) => r.id === turnover.reservationId) : undefined;
    const day = finding.detectedDaysAgo;
    const daysLeft = Math.max(0, CLAIM_WINDOW_DAYS - day);
    const deadline = new Date(ds.now + daysLeft * DAY_MS).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return { finding, account, prop, insp, res, day, daysLeft, deadline };
  }, [ds, id, findingId]);

  if (!data || !data.account) return <NotFoundView what="This claim" />;
  const { finding, account, prop, res, day, daysLeft, deadline } = data;
  const home = prop?.name ?? finding.propertyId;
  const expired = day > CLAIM_WINDOW_DAYS;
  const stay = res ? `${res.guest}, ${shortDate(ds.now, res.checkInDaysAgo)} to ${shortDate(ds.now, res.checkOutDaysAgo)}` : 'Not linked';
  const summary = claimSummary(ds, finding);

  const onCopy = async () => {
    const outcome = await copyText(summary, fieldRef.current);
    setMsg(outcome === 'copied' ? 'Claim summary copied' : 'Text selected: press Ctrl+C or ⌘C to copy');
  };

  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb">
        <a href={href({ name: 'account', id })}>← {account.name}</a>
      </nav>
      <div className="page-head">
        <div>
          <h1>Claim packet: {home}</h1>
          <p>
            {finding.description} · {finding.room}
          </p>
        </div>
        <span className={`pill ${expired ? 'pill-neutral' : 'pill-critical'}`}>{expired ? 'Window closed' : `${daysLeft} days left`}</span>
      </div>

      <section className="card" aria-labelledby="clock-title">
        <div className="card-head">
          <h2 id="clock-title" data-testid="claim-day">
            Day {day} of {CLAIM_WINDOW_DAYS}
          </h2>
          <span className="card-sub">Airbnb and Vrbo damage claims must be filed within {CLAIM_WINDOW_DAYS} days</span>
        </div>
        <div
          className="progress"
          role="progressbar"
          aria-label="Claim window used"
          aria-valuemin={0}
          aria-valuemax={CLAIM_WINDOW_DAYS}
          aria-valuenow={Math.min(day, CLAIM_WINDOW_DAYS)}
          aria-valuetext={`Day ${day} of ${CLAIM_WINDOW_DAYS}`}
        >
          <div className="progress-fill" style={{ width: `${(Math.min(day, CLAIM_WINDOW_DAYS) / CLAIM_WINDOW_DAYS) * 100}%` }} />
        </div>
        <p className="card-sub" style={{ marginTop: 8 }}>
          {expired ? 'The claim window has closed.' : `File by ${deadline}.`}
        </p>
      </section>

      <div className="grid grid-2 section" style={{ alignItems: 'start' }}>
        <section className="card" aria-labelledby="ev-title">
          <div className="card-head">
            <h2 id="ev-title">Evidence</h2>
            <span className="card-sub">video at {formatSeconds(finding.video_timestamp_seconds)}</span>
          </div>
          <div className="evidence-pair">
            <figure>
              <EvidenceImage room={finding.room} variant="before" title={`${finding.room} at baseline, before the stay`} />
              <figcaption>Before (baseline)</figcaption>
            </figure>
            <figure>
              <EvidenceImage room={finding.room} variant="after" title={`${finding.room} after the stay, damage circled in red`} />
              <figcaption>After stay: damage circled</figcaption>
            </figure>
          </div>
          <p className="card-sub" style={{ marginTop: 10 }}>
            Illustrations stand in for the real photos. Real media links expire after 900 seconds, so a production version would fetch fresh links on open.
          </p>
        </section>
        <section className="card" aria-labelledby="det-title">
          <div className="card-head">
            <h2 id="det-title">Details</h2>
          </div>
          <dl className="evidence" style={{ marginTop: 0 }}>
            <dt>Room</dt>
            <dd>{finding.room}</dd>
            <dt>Severity</dt>
            <dd>
              {finding.severity} · {finding.category} · {finding.comparison}
            </dd>
            <dt>Video timestamp</dt>
            <dd>
              {formatSeconds(finding.video_timestamp_seconds)} ({finding.video_timestamp_seconds}s)
            </dd>
            <dt>Reservation</dt>
            <dd>{stay}</dd>
            <dt>Estimated cost</dt>
            <dd>${finding.estimatedCost.toLocaleString('en-US')}</dd>
            <dt>Status</dt>
            <dd>{finding.actioned ? 'Actioned' : 'Not yet claimed'}</dd>
          </dl>
          <label className="field-label" htmlFor="claim-summary" style={{ marginTop: 16 }}>
            Claim summary (ready to paste)
          </label>
          <textarea id="claim-summary" ref={fieldRef} readOnly value={summary} style={{ minHeight: 230 }} className="code" />
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" className="btn btn-primary" onClick={onCopy}>
              Copy claim summary
            </button>
            <span role="status" aria-live="polite" className="muted" style={{ fontSize: 13 }}>
              {msg}
            </span>
          </div>
        </section>
      </div>
    </>
  );
}
