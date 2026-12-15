import { useRef, useState } from 'react';
import { Badge, Button, Card, type BadgeTone } from '../components/kit';
import { EXAMPLE_QUESTIONS } from '../data/examples';
import { DEMO_MODE, localDeps } from '../lib/agentClient';
import { fetchCopilot, type CopilotResponse } from '../lib/api';
import { orchestrate } from '../lib/orchestrator';
import { useDemo } from '../state/store';

const SOURCE_NAME: Record<string, string> = { groq: 'Groq', gemini: 'Gemini', 'workers-ai': 'Workers AI', extractive: 'Quoted from the sources', none: 'No model call' };
const OUTCOME: Record<CopilotResponse['outcome'], { label: string; tone: BadgeTone }> = {
  answered: { label: 'Answered', tone: 'success' },
  idk: { label: "I don't know", tone: 'moderate' },
  refused: { label: 'Refused', tone: 'critical' },
};

export function SupportView() {
  const { ds, addTrace } = useDemo();
  const [question, setQuestion] = useState('');
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<CopilotResponse | null>(null);
  const [asked, setAsked] = useState('');
  const seq = useRef(0);

  const ask = async (q: string) => {
    const text = q.trim();
    if (text.length < 3) return;
    const mine = ++seq.current;
    setBusy(true);
    setAsked(text);
    // The same orchestrator the Worker runs, in the browser: recorded replies in demo mode, otherwise the quoted-passage answer.
    const local = await orchestrate(ds, { type: 'copilot', question: text, accountId: account || undefined }, localDeps());
    addTrace(local.trace);
    const asLocal: CopilotResponse = { ...local.result, citations: local.result.citations };
    if (mine === seq.current) setRes(asLocal);
    // Recorded questions replay exactly; anything else (or a quoted-passage fallback) goes to the live model when the Worker is connected.
    if (!DEMO_MODE || (local.result.outcome === 'answered' && local.result.source === 'extractive')) {
      const remote = await fetchCopilot(text, account || undefined);
      if (remote && mine === seq.current) setRes(remote);
    }
    if (mine === seq.current) setBusy(false);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <span className="label">Support Copilot</span>
          <h1>Ask a support question and get an answer with its sources</h1>
          <p>
            It searches a runbook and, when you name an account, that account&apos;s own data. If it cannot find enough evidence it says it doesn&apos;t know, and it never answers without citing what it used.
          </p>
        </div>
      </div>

      <p className="note" data-testid="kb-disclaimer">
        Sources are marked. &quot;RapidEye public partner guide&quot; entries are my summaries of RapidEye&apos;s published integration guide, section by section; read the guide for the authoritative text. &quot;Author playbook&quot; entries are my own advice and are not RapidEye documentation.
        Account data is synthetic.
      </p>

      <Card label="Ask" title="Your question">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(question);
          }}
        >
          <div className="stack" style={{ gap: 12 }}>
            <label className="label" htmlFor="q">
              Question
            </label>
            <textarea id="q" data-testid="support-q" className="draft-text" rows={2} maxLength={400} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="For example: How do I fix an unmapped Slack channel?" />
            <div className="row-actions">
              <label className="sr-only" htmlFor="acct">
                Account
              </label>
              <select id="acct" value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Account to include">
                <option value="">Runbook only (or name an account in the question)</option>
                {ds.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    Include {a.name} data
                  </option>
                ))}
              </select>
              <Button type="submit" variant="primary" disabled={busy || question.trim().length < 3}>
                {busy ? 'Searching…' : 'Ask'}
              </Button>
            </div>
            <div className="row-actions" aria-label="Example questions">
              {EXAMPLE_QUESTIONS.map((q) => (
                <Button
                  key={q}
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setQuestion(q);
                    void ask(q);
                  }}
                >
                  {q}
                </Button>
              ))}
            </div>
          </div>
        </form>
      </Card>

      {res && (
        <Card label="Answer" title={asked} className="draft-card" labelledBy="ans-title">
          <div className="row-actions" style={{ marginBottom: 12 }}>
            <Badge tone={OUTCOME[res.outcome].tone}>
              <span data-testid="support-outcome">{OUTCOME[res.outcome].label}</span>
            </Badge>
            <Badge tone={res.source === 'extractive' || res.source === 'none' ? 'neutral' : 'info'}>
              <span data-testid="support-source">{SOURCE_NAME[res.source] ?? res.source}</span>
            </Badge>
            <span className="muted" data-testid="support-rounds">
              {res.rounds === 0 ? 'Not searched' : `Searched ${res.rounds} round${res.rounds === 1 ? '' : 's'}`}
            </span>
          </div>
          <p data-testid="support-answer" style={{ fontSize: 'var(--fs-body)', lineHeight: 1.55, maxWidth: '70ch' }}>
            {res.answer}
          </p>
          {res.citations.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <h3 style={{ marginBottom: 8 }}>Sources</h3>
              <ul className="source-list" data-testid="support-sources">
                {res.citations.map((c) => (
                  <li key={c.id}>
                    <details>
                      <summary>
                        <strong>{c.title}</strong> <span className="muted">· {c.kind === 'account' ? 'account data' : c.source.startsWith('RapidEye') ? 'RapidEye public guide' : 'author playbook'} · {c.id}</span>
                      </summary>
                      <p>{c.text}</p>
                      <p className="muted">{c.source}</p>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {res.queries.length > 1 && (
            <p className="muted" style={{ marginTop: 12 }}>
              Searches tried: {res.queries.join(' → ')}
            </p>
          )}
        </Card>
      )}
    </>
  );
}
