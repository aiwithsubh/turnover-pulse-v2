import { useState } from 'react';
import type { EventType } from '../lib/events';
import { useDemo, type LogEntry } from '../state/store';

const BUTTONS: { type: EventType; label: string }[] = [
  { type: 'inspection.failed', label: 'inspection.failed (too short)' },
  { type: 'inspection.completed', label: 'inspection.completed (findings)' },
  { type: 'inspection.recording_completed', label: 'inspection.recording_completed' },
];

const KIND_LABEL: Record<LogEntry['kind'], string> = { send: 'Sent', replay: 'Replayed', tamper: 'Tampered' };

function Entry({ e }: { e: LogEntry }) {
  return (
    <div className="log-entry" data-testid="log-entry" data-ok={e.ok}>
      <div>
        <strong>{KIND_LABEL[e.kind]}</strong> {e.type} <span className="muted">{e.webhookId}</span>
      </div>
      {e.checks.map((c) => (
        <div className="log-check" key={c.name}>
          <span className={c.pass ? 'ok-text' : 'bad-text'}>{c.pass ? '✓ PASS' : '✗ FAIL'}</span>
          <span>
            {c.name === 'signature' && !c.pass ? 'signature invalid: ' : ''}
            {c.name === 'duplicate' && !c.pass ? 'duplicate rejected: ' : ''}
            {c.detail}
          </span>
        </div>
      ))}
      <div>
        {e.ok ? (
          <span className="ok-text">
            Accepted · health {e.scoreBefore?.toFixed(2)} → {e.scoreAfter?.toFixed(2)}
          </span>
        ) : (
          <span className="bad-text">Rejected · data unchanged</span>
        )}
      </div>
      {e.remote ? <div className="muted">Real endpoint (Worker /webhook): {e.remote}</div> : null}
    </div>
  );
}

export function WebhookPanel({ accountId, accountName }: { accountId: string; accountName: string }) {
  const { sendEvent, replay, tamper, reset, log, last, lastPayload, busy } = useDemo();
  const [showPayload, setShowPayload] = useState(false);
  const entries = log.filter((e) => e.accountId === accountId);

  return (
    <section className="card" aria-labelledby="wh-title">
      <div className="card-head">
        <div>
          <span className="label">Standard Webhooks</span>
          <h2 id="wh-title">Live webhook demo</h2>
          <p className="card-sub">
            Signs a test event for {accountName} with HMAC-SHA256 (Standard Webhooks) in your browser, then runs it through the same verify function a real receiver uses.
          </p>
        </div>
      </div>
      <div className="row">
        {BUTTONS.map((b) => (
          <button key={b.type} type="button" className="btn btn-sm code" disabled={busy} onClick={() => void sendEvent(accountId, b.type)}>
            {b.label}
          </button>
        ))}
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button type="button" className="btn btn-sm" disabled={busy || !last} onClick={() => void replay()}>
          Replay same event
        </button>
        <button type="button" className="btn btn-sm" disabled={busy || !last} onClick={() => void tamper()}>
          Tamper
        </button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={reset}>
          Reset demo
        </button>
        {lastPayload ? (
          <button type="button" className="btn btn-sm btn-ghost" aria-expanded={showPayload} onClick={() => setShowPayload((s) => !s)}>
            {showPayload ? 'Hide payload' : 'Show payload'}
          </button>
        ) : null}
      </div>
      {showPayload && lastPayload ? (
        <pre className="payload" style={{ marginTop: 12 }} tabIndex={0} aria-label="Last signed payload">
          {lastPayload}
        </pre>
      ) : null}
      <div style={{ marginTop: 12 }}>
        <h3 className="sr-only">Verification log</h3>
        <div className="log" role="log" aria-live="polite" aria-label="Verification log" tabIndex={0}>
          {entries.length === 0 ? <span className="muted">No events yet. Send one to see the verification steps.</span> : entries.map((e) => <Entry key={e.key} e={e} />)}
        </div>
      </div>
    </section>
  );
}
