import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Alert } from '../lib/alerts';
import { draftFix, sourceLabel, type DraftResult } from '../lib/draft';
import { supportsLanguage, type Tone } from '../lib/templates';
import type { Language } from '../lib/types';
import { copyText } from './copy';
import { SkeletonBlock } from './ui';

export function DraftPanel({ alert }: { alert: Alert }) {
  const uid = useId();
  const [tone, setTone] = useState<Tone>('friendly');
  const [recipientIndex, setRecipientIndex] = useState(0);
  const recipient = alert.recipients[recipientIndex] ?? alert.recipients[0];
  const [language, setLanguage] = useState<Language>(recipient?.language ?? 'en');
  const [result, setResult] = useState<DraftResult | null>(null);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [copyMsg, setCopyMsg] = useState('');
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const reqId = useRef(0);
  const showLanguage = supportsLanguage(alert.type, 'es');

  const run = useCallback(
    async (regenerate: boolean) => {
      const id = ++reqId.current;
      setLoading(true);
      setCopyMsg('');
      const r = await draftFix(alert, { tone, language, recipientIndex, regenerate });
      if (id !== reqId.current) return; // a newer request superseded this one
      setResult(r);
      setText(r.text);
      setLoading(false);
    },
    [alert, tone, language, recipientIndex],
  );

  useEffect(() => {
    // Draft generation is an async external fetch; state updates happen after it resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void run(false);
  }, [run]);

  const onCopy = async () => {
    const outcome = await copyText(text, fieldRef.current);
    setCopyMsg(outcome === 'copied' ? 'Copied to clipboard' : 'Text selected: press Ctrl+C or ⌘C to copy');
  };

  return (
    <section className="draft-panel" aria-label={`Draft fix for ${alert.title}`}>
      <div className="draft-controls">
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="field-label">Tone</legend>
          <div className="seg">
            {(['friendly', 'direct'] as const).map((t) => (
              <label key={t}>
                <input type="radio" name={`${uid}-tone`} value={t} checked={tone === t} onChange={() => setTone(t)} />
                <span>{t === 'friendly' ? 'Friendly' : 'Direct'}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {alert.recipients.length > 1 ? (
          <div>
            <label className="field-label" htmlFor={`${uid}-rec`}>
              Recipient
            </label>
            <select
              id={`${uid}-rec`}
              value={recipientIndex}
              onChange={(e) => {
                const i = Number(e.target.value);
                setRecipientIndex(i);
                setLanguage(alert.recipients[i]?.language ?? 'en');
              }}
            >
              {alert.recipients.map((r, i) => (
                <option key={r.name} value={i}>
                  {r.name} ({r.language === 'es' ? 'Spanish' : 'English'})
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {showLanguage ? (
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field-label">Language</legend>
            <div className="seg">
              {(['en', 'es'] as const).map((l) => (
                <label key={l}>
                  <input type="radio" name={`${uid}-lang`} value={l} checked={language === l} onChange={() => setLanguage(l)} />
                  <span>{l === 'en' ? 'English' : 'Español'}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div style={{ marginLeft: 'auto' }} className="row">
          {result && !loading ? (
            <span className={`pill ${result.source === 'template' ? 'pill-neutral' : 'pill-info'}`} data-testid="draft-source">
              {sourceLabel(result)}
              {result.cached ? ' · cached' : ''}
            </span>
          ) : null}
        </div>
      </div>

      {loading ? (
        <SkeletonBlock height={220} label="Drafting" />
      ) : (
        <>
          <label className="sr-only" htmlFor={`${uid}-text`}>
            Draft text (editable)
          </label>
          <textarea id={`${uid}-text`} ref={fieldRef} value={text} onChange={(e) => setText(e.target.value)} data-testid="draft-text" spellCheck />
        </>
      )}
      <div className="row" style={{ marginTop: 10 }}>
        <button type="button" className="btn btn-primary" onClick={onCopy} disabled={loading || !text}>
          Copy
        </button>
        <button type="button" className="btn" onClick={() => void run(true)} disabled={loading}>
          Regenerate
        </button>
        <span role="status" aria-live="polite" className="muted" style={{ fontSize: 13 }}>
          {copyMsg}
        </span>
      </div>
    </section>
  );
}
