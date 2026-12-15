import { useMemo } from 'react';
import { Badge, Card, Kpi, TableWrap } from '../components/kit';
import { href } from '../state/router';
import { ROLLOUT, rolloutAll, STAGES, STAGE_LABEL, type RolloutStatus } from '../lib/rollout';
import { useDemo } from '../state/store';

function usd(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

function Stepper({ s }: { s: RolloutStatus }) {
  return (
    <ol className="stepper" aria-label={`${s.accountName} rollout stages`}>
      {STAGES.map((st) => {
        const crit = s.criteria.find((c) => c.stage === st);
        const done = crit ? crit.met : s.computed === 'expand';
        const current = st === s.computed;
        return (
          <li key={st} className={`step${done ? ' step-done' : ''}${current ? ' step-current' : ''}`} aria-current={current ? 'step' : undefined}>
            <span className="step-dot" aria-hidden="true">{done ? '✓' : ''}</span>
            <span className="step-label">{STAGE_LABEL[st]}</span>
            <span className="sr-only">{done ? ' (met)' : current ? ' (next to do)' : ' (not yet)'}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function RolloutView() {
  const { ds } = useDemo();
  const all = useMemo(() => rolloutAll(ds), [ds]);
  const rolling = all.filter((s) => s.inRollout);
  const live = all.filter((s) => !s.inRollout);
  const stalled = rolling.filter((s) => s.stalled);
  const mismatched = all.filter((s) => s.mismatch);

  return (
    <>
      <div className="page-head">
        <div>
          <span className="label">Rollout Tracker</span>
          <h1>{stalled.length === 0 ? 'No rollout is stalled' : `${stalled.length} rollout${stalled.length === 1 ? ' is' : 's are'} stalled`}</h1>
          <p>
            Each account moves through six stages: homes synced, baselines, checklist, pilot, day-14 review, full rollout. A stage is done only when the data meets its exit criterion. The computed stage can differ from the one someone declared, and the
            tracker says so.
          </p>
        </div>
      </div>

      <section className="grid grid-kpi" aria-label="Rollout summary">
        <Kpi label="Rolling out now" value={rolling.length} note={`connected within ${ROLLOUT.rolloutWindowDays} days`} testId="ro-rolling" />
        <Kpi label="Stalled" value={stalled.length} note="past the target day for their stage" tone={stalled.length ? 'warning' : undefined} testId="ro-stalled" />
        <Kpi label="Declared stage is wrong" value={mismatched.length} note="data disagrees with the label" testId="ro-mismatch" />
        <Kpi label="Live accounts" value={live.length} note="past the rollout window" testId="ro-live" />
      </section>

      {[...rolling, ...live].map((s) => (
        <Card key={s.accountId} label={s.inRollout ? 'Rolling out' : 'Live'} title={s.accountName} sub={`Connected ${s.daysConnected} days ago`} className="rollout-card" labelledBy={`ro-${s.accountId}`}>
          <div data-testid={`rollout-${s.accountId}`} data-computed={s.computed} data-declared={s.declared} data-stalled={s.stalled}>
            <div className="row-actions" style={{ marginBottom: 12 }}>
              {s.stalled && <Badge tone="critical">Stalled</Badge>}
              {s.mismatch === 'ahead' && <Badge tone="watch">Declared {STAGE_LABEL[s.declared]}, data says {STAGE_LABEL[s.computed]}</Badge>}
              {s.mismatch === 'ready' && <Badge tone="info">Declared {STAGE_LABEL[s.declared]}, data supports {STAGE_LABEL[s.computed]}</Badge>}
              {!s.stalled && !s.mismatch && <Badge tone="success">On track</Badge>}
              <a href={href({ name: 'account', id: s.accountId })}>Open account</a>
            </div>
            <Stepper s={s} />
            <ul className="criteria">
              {s.criteria.map((c) => (
                <li key={c.stage}>
                  <span aria-hidden="true">{c.met ? '✓' : '○'}</span> <strong>{c.label}</strong>: {c.detail}
                  <span className="sr-only">{c.met ? ' (met)' : ' (not met)'}</span>
                </li>
              ))}
            </ul>
            <p data-testid="ro-next" style={{ marginTop: 12 }}>
              <strong>Next action:</strong> {s.nextAction}
            </p>
            {s.inRollout && (
              <details style={{ marginTop: 12 }}>
                <summary>Day-14 go/no-go summary</summary>
                <dl className="facts" data-testid="ro-day14">
                  <dt>Damage caught, last 14 days</dt>
                  <dd>{usd(s.day14.dollarsCaught)} estimated across {s.day14.claimable} claimable findings</dd>
                  <dt>Inspections</dt>
                  <dd>{s.day14.inspections.toLocaleString('en-US')}</dd>
                  <dt>Hours saved (assumption)</dt>
                  <dd>
                    {s.day14.hoursSaved} h, assuming {ROLLOUT.minutesPerInspection} minutes to watch one walkthrough. This is an assumption, not a measurement.
                  </dd>
                  <dt>Recommendation</dt>
                  <dd>
                    <strong>{s.day14.go ? 'Go' : 'Not yet'}</strong>. {s.day14.reason}
                  </dd>
                </dl>
              </details>
            )}
          </div>
        </Card>
      ))}

      <Card label="Table" title="All accounts" flush>
        <TableWrap label="Rollout by account">
          <table data-testid="ro-table">
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">Declared</th>
                <th scope="col">From the data</th>
                <th scope="col" className="num">Criteria met</th>
                <th scope="col" className="num">Days connected</th>
              </tr>
            </thead>
            <tbody>
              {all.map((s) => (
                <tr key={s.accountId}>
                  <td>{s.accountName}</td>
                  <td>{STAGE_LABEL[s.declared]}</td>
                  <td>{STAGE_LABEL[s.computed]}</td>
                  <td className="num">{s.completed} of 5</td>
                  <td className="num">{s.daysConnected}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Card>
      <p className="muted note">
        Two proxies, stated plainly: &quot;checklist approved&quot; is measured as checklist steps being verified in inspections, and baseline coverage counts homes with at least one baseline, not rooms. Hours saved is an assumption.
      </p>
    </>
  );
}
