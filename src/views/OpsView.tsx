import { useEffect, useMemo, useState } from 'react';
import { Badge, Card, Kpi, TableWrap } from '../components/kit';
import { DEMO_MODE, RECORDINGS } from '../lib/agentClient';
import { fetchTraces, fetchUsage, type UsageToday } from '../lib/api';
import { PRICES } from '../lib/costs';
import { summarize, type Group, type TraceRecord } from '../lib/traces';
import { useDemo } from '../state/store';

function ms(n: number | null): string {
  return n === null ? '—' : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`;
}
function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}
function usd(n: number | null, unpriced: number): string {
  if (n === null) return unpriced > 0 ? 'n/a' : '$0.00';
  return `${n < 0.01 && n > 0 ? '<$0.01' : '$' + n.toFixed(2)}${unpriced > 0 ? ' + n/a' : ''}`;
}

function GroupTable({ title, label, rows, keyHeader }: { title: string; label: string; rows: Group[]; keyHeader: string }) {
  return (
    <Card label={label} title={title} flush>
      {rows.length === 0 ? (
        <p className="empty">No runs yet.</p>
      ) : (
        <TableWrap label={title}>
          <table data-testid={`ops-${label.toLowerCase().replace(/\s+/g, '-')}`}>
            <thead>
              <tr>
                <th scope="col">{keyHeader}</th>
                <th scope="col" className="num">Runs</th>
                <th scope="col" className="num">p50</th>
                <th scope="col" className="num">p95</th>
                <th scope="col" className="num">Template fallback</th>
                <th scope="col" className="num">Cache hits</th>
                <th scope="col" className="num">Tokens in / out</th>
                <th scope="col" className="num">At paid list price</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.key}>
                  <td>{g.key}</td>
                  <td className="num">{g.runs}</td>
                  <td className="num">{ms(g.p50)}</td>
                  <td className="num">{ms(g.p95)}</td>
                  <td className="num">{pct(g.fallbackRate)}</td>
                  <td className="num">{pct(g.cacheRate)}</td>
                  <td className="num">
                    {g.inputTokens.toLocaleString('en-US')} / {g.outputTokens.toLocaleString('en-US')}
                  </td>
                  <td className="num">{usd(g.paidCost, g.unpricedRuns)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </Card>
  );
}

export function OpsView() {
  const { traces } = useDemo();
  const [remote, setRemote] = useState<{ traces: TraceRecord[] | null; usage: UsageToday | null } | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all([fetchTraces(), fetchUsage()]).then(([t, u]) => {
      if (live) setRemote({ traces: t, usage: u });
    });
    return () => {
      live = false;
    };
  }, []);

  const all = useMemo(() => [...traces, ...(remote?.traces ?? [])], [traces, remote]);
  const sum = useMemo(() => summarize(all), [all]);
  const loading = remote === null;
  const usage = remote?.usage ?? null;

  return (
    <>
      <div className="page-head">
        <div>
          <span className="label">Ops · agent runs</span>
          <h1>What the agents did, how fast, and what it would cost</h1>
          <p>
            Every agent run is traced: provider, model, tokens, latency, and whether it fell back to a template. On the free tiers the real bill is $0. The last column shows what the same runs would cost at paid list prices, for the
            models where I could read a price from the provider&apos;s own page. Others show n/a.
          </p>
        </div>
        <Badge tone={DEMO_MODE ? 'info' : 'neutral'}>
          <span data-testid="ops-mode">{DEMO_MODE ? `Demo replay · ${RECORDINGS.length} recorded replies` : 'No recordings: live or template'}</span>
        </Badge>
      </div>

      <section className="grid grid-kpi" aria-label="Ops summary">
        <Kpi label="Agent runs" value={sum.total.runs} note={`${traces.length} in this browser · ${remote?.traces?.length ?? 0} from the Worker`} testId="ops-runs" />
        <Kpi label="Latency p95" value={ms(sum.total.p95)} note={`p50 ${ms(sum.total.p50)}`} testId="ops-p95" />
        <Kpi label="Template fallback" value={sum.total.runs ? pct(sum.total.fallbackRate) : '—'} note="runs where no model reply passed the guardrails" testId="ops-fallback" />
        <Kpi label="Injection attempts caught" value={sum.injectionsCaught} note={`${sum.piiMasked} personal details masked`} tone={sum.injectionsCaught > 0 ? 'warning' : undefined} testId="ops-injections" />
      </section>

      {sum.total.runs > 0 && sum.modelRuns === 0 && (
        <p className="note" data-testid="ops-no-model">
          No model-written runs yet: every run so far used the template path, so tokens and cost are zero. To record real runs, set <code>GROQ_API_KEY</code> or <code>GEMINI_API_KEY</code> in your own shell and run{' '}
          <code>npm run record</code>.
        </p>
      )}

      <Card label="Free-tier headroom" title="Today's quota" sub={loading ? 'Checking the Worker…' : usage ? 'From the Worker' : 'Worker not connected'}>
        {usage ? (
          <>
            <div className="progress" role="progressbar" aria-label="Daily model calls used" aria-valuemin={0} aria-valuemax={usage.cap} aria-valuenow={usage.calls}>
              <div className="progress-fill" style={{ width: `${Math.min(100, (usage.calls / usage.cap) * 100)}%` }} />
            </div>
            <p className="muted" data-testid="ops-quota">
              {usage.calls} of {usage.cap} calls used today ({usage.llm} written by a model, {usage.fallbacks} fell back to a template). The cap sits well under each provider&apos;s free limit.
            </p>
          </>
        ) : (
          <p className="muted">Connect the Worker to see today&apos;s usage. In local mode nothing is sent to any provider.</p>
        )}
      </Card>

      <GroupTable title="By agent" label="By agent" rows={sum.byAgent} keyHeader="Agent" />
      <GroupTable title="By model" label="By model" rows={sum.byModel} keyHeader="Provider · model" />
      <GroupTable title="By account" label="By account" rows={sum.byAccount} keyHeader="Account" />

      <p className="muted note">
        Prices read from the provider pages on 2026-12-15 (USD per million tokens, input / output):{' '}
        {Object.entries(PRICES).map(([m, p]) => `${m} ${p.inputPerM} / ${p.outputPerM}`).join('; ')}. Groq models are unpriced here because their pricing page could not be read automatically; I do not guess a number.
      </p>
    </>
  );
}
