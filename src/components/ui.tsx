import { Component, type ReactNode } from 'react';
import type { AlertSeverity } from '../lib/alerts';
import { SEVERITY_LABEL } from '../lib/alerts';
import { STATUS_LABEL, statusFor } from '../lib/score';

export function ScorePill({ score, decimals = 0 }: { score: number; decimals?: number }) {
  const status = statusFor(score);
  return (
    <span className={`pill score-pill pill-${status}`} data-status={status} data-score={score.toFixed(4)}>
      <span className="dot" aria-hidden="true" />
      <span className="num">{score.toFixed(decimals)}</span>
      <span>{STATUS_LABEL[status]}</span>
    </span>
  );
}

export function SeverityPill({ severity }: { severity: AlertSeverity }) {
  return (
    <span className={`pill pill-${severity}`}>
      <span className="dot" aria-hidden="true" />
      {SEVERITY_LABEL[severity]}
    </span>
  );
}

export function Delta({ before, after }: { before: number; after: number }) {
  const d = after - before;
  if (Math.abs(d) < 0.005) return <span className="delta pill-neutral">±0.00</span>;
  return (
    <span className={`delta ${d < 0 ? 'delta-down' : 'delta-up'}`} aria-label={`Score changed by ${d.toFixed(2)} since the first test event`}>
      {d < 0 ? '▼' : '▲'} {Math.abs(d).toFixed(2)}
    </span>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty" role="status">
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function SkeletonBlock({ height = 120, label = 'Loading' }: { height?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite">
      <div className="skeleton" style={{ height }} />
      <span className="sr-only">{label}…</span>
    </div>
  );
}

interface BoundaryProps {
  children: ReactNode;
  name: string;
  resetKey?: string;
}

interface BoundaryState {
  error: Error | null;
  resetKey?: string;
}

/**
 * One per view: a bug in one view shows a friendly fallback instead of blanking the app.
 * No external error tracker by design (zero third-party runtime dependencies).
 */
export class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): Partial<BoundaryState> | null {
    if (props.resetKey !== state.resetKey) return { error: null, resetKey: props.resetKey };
    return null;
  }

  render() {
    if (this.state.error) {
      return (
        <div className="card empty" role="alert">
          <h3>This view hit a problem</h3>
          <p>The rest of the app still works. Reload just this view, or press Reset demo.</p>
          <p style={{ marginTop: 12 }}>
            <button className="btn btn-primary" type="button" onClick={() => this.setState({ error: null })}>
              Reload view
            </button>
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}
