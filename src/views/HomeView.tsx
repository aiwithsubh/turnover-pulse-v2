import { useMemo, useState } from 'react';
import { Sparkline } from '../components/charts';
import { Badge, FarCell, Kpi, Tabs, TableWrap } from '../components/kit';
import { ScorePill } from '../components/ui';
import { alertsForAccount } from '../lib/alerts';
import { damageDollarsAtRisk } from '../lib/analytics';
import { farForAccount, farOf } from '../lib/far';
import { healthScore, scoreSparkline } from '../lib/score';
import type { RolloutStage } from '../lib/types';
import { href } from '../state/router';
import { useDemo } from '../state/store';

type Filter = 'all' | 'at_risk' | 'rollout';

const STAGE_LABEL: Record<RolloutStage, string> = {
  connect: 'Connect',
  baseline: 'Baseline',
  checklist: 'Checklist',
  pilot: 'Pilot',
  review: 'Review',
  expand: 'Live',
};

export function HomeView() {
  const { ds } = useDemo();
  const [filter, setFilter] = useState<Filter>('all');
  const rows = useMemo(
    () =>
      ds.accounts
        .map((a) => {
          const h = healthScore(ds, a.id);
          const wk = farForAccount(ds, a.id, 0, 6);
          return { account: a, health: h, alerts: alertsForAccount(ds, a.id), spark: scoreSparkline(ds, a.id), far: wk.delivered > 0 ? wk.far : null, farN: wk.delivered };
        })
        .sort((x, y) => x.health.score - y.health.score),
    [ds],
  );
  const atRisk = rows.filter((r) => r.health.status === 'at_risk').length;
  const rollout = rows.filter((r) => r.account.rolloutStage !== 'expand').length;
  const openAlerts = rows.reduce((s, r) => s + r.alerts.length, 0);
  const dollars = damageDollarsAtRisk(ds);
  const portfolioFar = farOf(ds.findings.filter((f) => f.detectedDaysAgo <= 6));
  const visible = rows.filter((r) => (filter === 'at_risk' ? r.health.status === 'at_risk' : filter === 'rollout' ? r.account.rolloutStage !== 'expand' : true));
  const today = new Date(ds.now).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  return (
    <>
      <div className="page-head">
        <div>
          <span className="label">Portfolio · {today}</span>
          <h1>
            {ds.accounts.length} accounts. {atRisk} at risk, {openAlerts} things to fix.
          </h1>
          <p>
            Every module here exists to move one number: the findings actioned rate. A finding counts once someone accepts it, turns it into a task or claim, or dismisses it with a reason.
          </p>
        </div>
      </div>

      <section className="grid grid-kpi" aria-label="Summary">
        <Kpi
          label="Findings actioned rate"
          value={`${Math.round(portfolioFar.far * 100)}%`}
          note={`${portfolioFar.actioned} of ${portfolioFar.delivered} findings, last 7 days`}
          tone={portfolioFar.far < 0.6 ? 'warning' : 'success'}
          testId="kpi-far"
        />
        <Kpi label="Accounts at risk" value={atRisk} note="health score under 60" tone={atRisk > 0 ? 'danger' : 'success'} testId="kpi-at-risk" />
        <Kpi label="Open alerts" value={openAlerts} note="across all accounts" testId="kpi-alerts" />
        <Kpi label="Damage $ in claim window" value={`$${dollars.toLocaleString('en-US')}`} note="new, unclaimed damage, 14 days or newer" testId="kpi-dollars" />
      </section>

      <section className="card card-flush section" aria-labelledby="acc-title">
        <div className="card-head">
          <div>
            <span className="label">Book of business</span>
            <h2 id="acc-title">Accounts</h2>
          </div>
          <span className="card-sub">Open an account to see why, and the drafted fix</span>
        </div>
        <div className="card-pad-x">
          <Tabs
            label="Filter accounts"
            value={filter}
            onChange={setFilter}
            tabs={[
              { id: 'all', label: 'All', count: rows.length },
              { id: 'at_risk', label: 'At risk', count: atRisk },
              { id: 'rollout', label: 'Rolling out', count: rollout },
            ]}
          />
        </div>
        <TableWrap label="Accounts table">
          <table className="accounts-table" data-testid="accounts-table">
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col" className="num">
                  Homes
                </th>
                <th scope="col">Health</th>
                <th scope="col">FAR, 7 days</th>
                <th scope="col">14-day trend</th>
                <th scope="col">Stage</th>
                <th scope="col">Renewal</th>
                <th scope="col">Top alert</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(({ account, health, alerts, spark, far, farN }) => (
                <tr key={account.id} className="clickable" data-account={account.id}>
                  <td>
                    <a className="row-link" href={href({ name: 'account', id: account.id })}>
                      {account.name}
                    </a>
                    <div className="card-sub">
                      {account.pms} · {account.tier}
                    </div>
                  </td>
                  <td className="num mono" data-label="Homes">
                    {account.homeCount}
                  </td>
                  <td data-label="Health">
                    <ScorePill score={health.score} />
                  </td>
                  <td data-label="FAR" title={farN > 0 ? `${farN} findings delivered in the last 7 days` : 'No findings delivered in the last 7 days'}>
                    <FarCell value={far} />
                  </td>
                  <td data-label="Trend">
                    <Sparkline values={spark} label={`${account.name} health`} />
                  </td>
                  <td data-label="Stage">
                    <Badge tone={account.rolloutStage === 'expand' ? 'success' : 'info'}>{STAGE_LABEL[account.rolloutStage]}</Badge>
                  </td>
                  <td data-label="Renewal">
                    {account.renewalInDays <= 60 ? <Badge tone="watch">In {account.renewalInDays} days</Badge> : <span className="muted">In {account.renewalInDays} days</span>}
                  </td>
                  <td className="top-alert" data-label="Top alert">
                    {alerts[0] ? alerts[0].title : <span className="muted">No open alerts</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </section>
    </>
  );
}
