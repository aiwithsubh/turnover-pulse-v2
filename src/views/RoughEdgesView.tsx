import { useEffect, useMemo, useState } from 'react';
import { Badge, Card, Kpi, TableWrap } from '../components/kit';
import { REQUESTS } from '../data/requests';
import { DEMO_MODE, localDeps } from '../lib/agentClient';
import { fetchInsights, type InsightsResponse } from '../lib/api';
import { guardUntrusted } from '../lib/harness';
import { orchestrate } from '../lib/orchestrator';
import { classifyRequest, roughEdges, tagFor, themeGroups, THEME_LABEL, WINDOW_DAYS } from '../lib/requests';
import { useDemo } from '../state/store';

const SOURCE_NAME: Record<string, string> = { groq: 'Groq', gemini: 'Gemini', 'workers-ai': 'Workers AI', template: 'Built-in template' };

export function RoughEdgesView() {
  const { ds, addTrace } = useDemo();
  const [snapshot] = useState(ds);
  const [insights, setInsights] = useState<InsightsResponse | null>(null);
  const names = useMemo(() => new Map(ds.accounts.map((a) => [a.id, a.name])), [ds]);
  const edges = useMemo(() => roughEdges(), []);
  const all = useMemo(() => themeGroups(), []);

  useEffect(() => {
    let live = true;
    void (async () => {
      const local = await orchestrate(snapshot, { type: 'insights' }, localDeps());
      addTrace(local.trace);
      if (live) setInsights({ items: local.result.items, source: local.result.source, model: local.result.model });
      if (DEMO_MODE && local.result.source !== 'template') return;
      const remote = await fetchInsights();
      if (live && remote) setInsights(remote);
    })();
    return () => {
      live = false;
    };
  }, [snapshot, addTrace]);

  const accountsAffected = new Set(edges.flatMap((g) => g.accounts)).size;
  const homes = edges.reduce((s, g) => s + g.homes, 0);
  const oneOff = REQUESTS.filter((r) => r.daysAgo < WINDOW_DAYS && tagFor(r, all) === 'one-off').length;
  const itemFor = (id: string) => insights?.items.find((i) => i.id === id);

  return (
    <>
      <div className="page-head">
        <div>
          <span className="label">Rough Edges Report · last {WINDOW_DAYS} days</span>
          <h1>
            {edges.length} problems hit more than one customer
          </h1>
          <p>
            Every customer request is tagged one-off or many-customer. A problem that shows up at two or more accounts lands here, ranked by customers affected, with a proposed fix for engineering. Counts and ranking are code; the
            wording is written by the Insights Agent from those counts.
          </p>
        </div>
        <Badge tone={insights && insights.source !== 'template' ? 'info' : 'neutral'}>
          <span data-testid="rough-source">{insights ? `Wording: ${SOURCE_NAME[insights.source] ?? insights.source}` : 'Writing…'}</span>
        </Badge>
      </div>

      <section className="grid grid-kpi" aria-label="Report summary">
        <Kpi label="Many-customer problems" value={edges.length} note="ranked below" testId="rough-count" />
        <Kpi label="Customers affected" value={accountsAffected} note="distinct accounts" testId="rough-accounts" />
        <Kpi label="Homes affected" value={homes} note="each account counted once per problem" testId="rough-homes" />
        <Kpi label="One-off requests" value={oneOff} note="handled by support, not in this report" testId="rough-oneoff" />
      </section>

      <Card label="Ranked" title="What to fix first" sub="Customers affected, then homes, then volume" flush>
        <TableWrap label="Rough edges ranked">
          <table data-testid="rough-table">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Problem</th>
                <th scope="col" className="num">
                  Customers
                </th>
                <th scope="col" className="num">
                  Homes
                </th>
                <th scope="col">Evidence</th>
                <th scope="col">Proposed fix</th>
              </tr>
            </thead>
            <tbody>
              {edges.map((g, i) => {
                const it = itemFor(g.theme);
                return (
                  <tr key={g.theme} data-theme={g.theme}>
                    <td className="num">{i + 1}</td>
                    <td>
                      <strong>{g.label}</strong>
                      <div>
                        <Badge tone={g.product ? 'critical' : 'neutral'}>{g.product ? 'product' : 'setup'}</Badge>
                      </div>
                    </td>
                    <td className="num">{g.accounts.length}</td>
                    <td className="num">{g.homes}</td>
                    <td className="why-cell">
                      <span data-testid="rough-summary">{it?.summary ?? ''}</span>
                      <div className="muted">{g.accounts.map((a) => names.get(a) ?? a).join(', ')}</div>
                    </td>
                    <td className="why-cell" data-testid="rough-fix">
                      {it?.fix ?? ''}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      </Card>

      <Card label="Tagging" title="Every request, tagged" sub="Theme comes from the request text; the tag from how many accounts share the theme" flush>
        <TableWrap label="Customer requests">
          <table data-testid="request-table">
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">Request</th>
                <th scope="col">Theme</th>
                <th scope="col">Tag</th>
              </tr>
            </thead>
            <tbody>
              {REQUESTS.filter((r) => r.daysAgo < WINDOW_DAYS)
                .sort((a, b) => a.daysAgo - b.daysAgo)
                .map((r) => {
                  const tag = tagFor(r, all);
                  return (
                    <tr key={r.id} data-tag={tag}>
                      <td>{names.get(r.accountId) ?? r.accountId}</td>
                      <td className="why-cell">{guardUntrusted(r.text, 180).text}</td>
                      <td>{THEME_LABEL[classifyRequest(r.text)]}</td>
                      <td>
                        <Badge tone={tag === 'many-customer' ? 'critical' : 'neutral'}>{tag}</Badge>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </TableWrap>
      </Card>
      <p className="muted note">Requests are synthetic, written for this demo. Nothing here is a real customer.</p>
    </>
  );
}
