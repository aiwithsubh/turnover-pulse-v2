import { useState } from 'react';
import { ALERT_TYPE_LABEL, type Alert } from '../lib/alerts';
import { href } from '../state/router';
import { DraftPanel } from './DraftPanel';
import { SeverityPill } from './ui';

export function AlertCard({ alert }: { alert: Alert }) {
  const [open, setOpen] = useState(false);
  const panelId = `draft-${alert.id.replace(/[^a-z0-9]/gi, '-')}`;
  return (
    <article className={`alert-card sev-${alert.severity}`} data-alert-type={alert.type} aria-labelledby={`${panelId}-title`}>
      <div className="row">
        <SeverityPill severity={alert.severity} />
        <span className="pill pill-neutral">{ALERT_TYPE_LABEL[alert.type]}</span>
      </div>
      <h3 className="alert-title" id={`${panelId}-title`}>
        {alert.title}
      </h3>
      <p className="alert-expl">{alert.explanation}</p>
      <dl className="evidence">
        {alert.evidence.map((e) => (
          <div key={e.label} style={{ display: 'contents' }}>
            <dt>{e.label}</dt>
            <dd>{e.value}</dd>
          </div>
        ))}
      </dl>
      <div className="row" style={{ marginTop: 14 }}>
        <button type="button" className="btn btn-primary" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide draft' : 'Draft fix'}
        </button>
        {alert.type === 'claim_clock' && alert.findingId ? (
          <a className="btn" href={href({ name: 'claim', id: alert.accountId, findingId: alert.findingId })}>
            Open claim packet
          </a>
        ) : null}
      </div>
      <div id={panelId}>{open ? <DraftPanel alert={alert} /> : null}</div>
    </article>
  );
}
