import { useMemo } from 'react';
import { EmptyState } from '../components/ui';
import { shortDate } from '../lib/analytics';
import { indexOf, safeRatio } from '../lib/score';
import type { FindingCategory } from '../lib/types';
import { href } from '../state/router';
import { useDemo } from '../state/store';
import { NotFoundView } from './NotFoundView';

const DAYS = 7;
const CATEGORY_LABEL: Record<FindingCategory, string> = { damage: 'Damage', cleaning: 'Cleaning', lost_item: 'Lost items' };

export function RecapView({ id }: { id: string }) {
  const { ds } = useDemo();
  const account = ds.accounts.find((a) => a.id === id);
  const data = useMemo(() => {
    if (!account) return null;
    const idx = indexOf(ds);
    const insp = (idx.inspectionsByAccount.get(id) ?? []).filter((i) => i.dayAgo < DAYS);
    const findings = (idx.findingsByAccount.get(id) ?? []).filter((f) => f.detectedDaysAgo < DAYS);
    const byCat: Record<FindingCategory, number> = { damage: 0, cleaning: 0, lost_item: 0 };
    findings.forEach((f) => (byCat[f.category] += 1));
    const damageDollars = findings.filter((f) => f.category === 'damage' && f.comparison === 'new').reduce((s, f) => s + f.estimatedCost, 0);
    const per = new Map<string, { inspections: number; ok: number; verified: number; missed: number }>();
    for (const i of insp) {
      const r = per.get(i.cleanerId) ?? { inspections: 0, ok: 0, verified: 0, missed: 0 };
      r.inspections++;
      if (i.status !== 'failed') r.ok++;
      r.verified += i.checklistCounts.verified;
      r.missed += i.checklistCounts.missed;
      per.set(i.cleanerId, r);
    }
    const names = new Map(ds.cleaners.map((c) => [c.id, c.name]));
    const leaders = [...per.entries()]
      .map(([cid, r]) => ({
        name: names.get(cid) ?? cid,
        inspections: r.inspections,
        success: safeRatio(r.ok, r.inspections, 0),
        checklist: safeRatio(r.verified, r.verified + r.missed, 0),
      }))
      .filter((r) => r.inspections >= 2)
      .sort((a, b) => b.success * 0.5 + b.checklist * 0.5 - (a.success * 0.5 + a.checklist * 0.5) || b.inspections - a.inspections)
      .slice(0, 5);
    return {
      inspections: insp.length,
      completed: insp.filter((i) => i.status === 'completed').length,
      byCat,
      total: findings.length,
      damageDollars,
      leaders,
    };
  }, [ds, id, account]);

  if (!account || !data) return <NotFoundView what={`Account “${id}”`} />;
  const range = `${shortDate(ds.now, DAYS - 1)} – ${shortDate(ds.now, 0)}`;

  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb">
        <a href={href({ name: 'account', id })}>← {account.name}</a>
      </nav>
      <div className="page-head">
        <div>
          <h1>Weekly owner recap</h1>
          <p>
            {account.name} · {range}
          </p>
        </div>
      </div>
      {data.inspections === 0 ? (
        <div className="card">
          <EmptyState title="No inspections this week">Once homes are recorded, the recap fills in automatically.</EmptyState>
        </div>
      ) : (
        <>
          <section className="grid grid-kpi" aria-label="This week">
            <div className="card kpi">
              <div className="kpi-label">Inspections</div>
              <div className="kpi-value">{data.inspections}</div>
              <div className="kpi-note">{data.completed} with a completed report</div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">Findings</div>
              <div className="kpi-value">{data.total}</div>
              <div className="kpi-note">damage, cleaning and lost items</div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">Damage caught</div>
              <div className="kpi-value">${data.damageDollars.toLocaleString('en-US')}</div>
              <div className="kpi-note">estimated, new damage only</div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">Homes</div>
              <div className="kpi-value">{account.homeCount}</div>
              <div className="kpi-note">{account.tier} tier</div>
            </div>
          </section>
          <div className="grid grid-2 section" style={{ alignItems: 'start' }}>
            <section className="card" aria-labelledby="cat-title">
              <div className="card-head">
                <h2 id="cat-title">Findings by category</h2>
              </div>
              {(Object.keys(data.byCat) as FindingCategory[]).map((c) => (
                <div className="leader" key={c}>
                  <span>{CATEGORY_LABEL[c]}</span>
                  <span className="mono">{data.byCat[c]}</span>
                </div>
              ))}
            </section>
            <section className="card" aria-labelledby="lb-title">
              <div className="card-head">
                <h2 id="lb-title">Cleaner leaderboard</h2>
                <span className="card-sub">recording success and checklist completion</span>
              </div>
              {data.leaders.length === 0 ? (
                <EmptyState title="Not enough inspections yet" />
              ) : (
                <ol style={{ margin: 0, paddingLeft: 20 }}>
                  {data.leaders.map((l) => (
                    <li key={l.name} className="leader">
                      <span>{l.name}</span>
                      <span className="mono">
                        {Math.round(l.success * 100)}% · {Math.round(l.checklist * 100)}% · {l.inspections} insp.
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}
