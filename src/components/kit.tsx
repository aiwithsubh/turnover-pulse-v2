// Base components. Built only from tokens.css variables through app.css classes.
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { HealthStatus } from '../lib/score';
import { href, type Route } from '../state/router';

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost'; size?: 'sm' | 'md' }) {
  const cls = ['btn', variant === 'primary' ? 'btn-primary' : variant === 'ghost' ? 'btn-ghost' : '', size === 'sm' ? 'btn-sm' : '', className].filter(Boolean).join(' ');
  return <button type={type} className={cls} {...rest} />;
}

export function Card({
  title,
  label,
  sub,
  flush = false,
  as: Tag = 'section',
  labelledBy,
  children,
  className = '',
}: {
  title?: string;
  label?: string;
  sub?: ReactNode;
  flush?: boolean;
  as?: 'section' | 'div';
  labelledBy?: string;
  children: ReactNode;
  className?: string;
}) {
  const id = labelledBy ?? (title ? `card-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : undefined);
  return (
    <Tag className={['card', flush ? 'card-flush' : '', className].filter(Boolean).join(' ')} aria-labelledby={title ? id : undefined}>
      {title || label || sub ? (
        <div className="card-head">
          <div>
            {label ? <span className="label">{label}</span> : null}
            {title ? <h2 id={id}>{title}</h2> : null}
          </div>
          {sub ? <span className="card-sub">{sub}</span> : null}
        </div>
      ) : null}
      {children}
    </Tag>
  );
}

export type BadgeTone = 'healthy' | 'watch' | 'at_risk' | 'critical' | 'moderate' | 'minor' | 'success' | 'info' | 'neutral' | 'outline';

/** Severity and state chips: Critical, Moderate, Minor, Pre-existing (outline), Verified/Fixed (success). */
export function Badge({ tone = 'neutral', children, title }: { tone?: BadgeTone; children: ReactNode; title?: string }) {
  return (
    <span className={`pill pill-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Kpi({
  label,
  value,
  note,
  tone,
  testId,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  tone?: 'danger' | 'warning' | 'success';
  testId?: string;
}) {
  return (
    <div className={['card', 'kpi', tone ? `kpi-tone-${tone}` : ''].filter(Boolean).join(' ')}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value" data-testid={testId}>
        {value}
      </div>
      {note ? <div className="kpi-note">{note}</div> : null}
    </div>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: readonly { id: T; label: string; count?: number }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} className="tab" aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}
          onKeyDown={(e) => {
            const i = tabs.findIndex((x) => x.id === value);
            const next = e.key === 'ArrowRight' ? tabs[(i + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(i - 1 + tabs.length) % tabs.length] : undefined;
            if (next) {
              e.preventDefault();
              onChange(next.id);
              document.getElementById(`tab-${next.id}`)?.focus();
            }
          }}
        >
          {t.label}
          {t.count !== undefined ? <span className="muted"> · {t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** A scrollable table region that keyboard users can reach. */
export function TableWrap({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={label}>
      {children}
    </div>
  );
}

/** A thin bar with the value beside it. `null` means there was nothing to measure, shown as a dash. */
export function FarCell({ value }: { value: number | null }) {
  if (value === null) return <span className="muted">—</span>;
  const p = Math.round(value * 100);
  return (
    <div className="far-cell">
      <div className="bar-track" role="meter" aria-label="Findings actioned rate" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p} aria-valuetext={`${p}%`}>
        <div className="bar-fill" style={{ width: `${p}%` }} />
      </div>
      <span className="far-value">{p}%</span>
    </div>
  );
}

export interface NavAccount {
  id: string;
  name: string;
  status: HealthStatus;
}

export function SidebarNav({ route, accounts }: { route: Route; accounts: NavAccount[] }) {
  const onPortfolio = route.name === 'home';
  return (
    <aside className="sidebar" aria-label="Sections">
      <nav>
        <div className="nav-group label">Command center</div>
        <a className="nav-link" href={href({ name: 'home' })} aria-current={onPortfolio ? 'page' : undefined}>
          Portfolio
        </a>
        <a className="nav-link" href={href({ name: 'triage' })} aria-current={route.name === 'triage' && !route.id ? 'page' : undefined}>
          Triage queue
        </a>
        <a className="nav-link" href={href({ name: 'ops' })} aria-current={route.name === 'ops' ? 'page' : undefined}>
          Ops
        </a>
        <a className="nav-link" href={href({ name: 'support' })} aria-current={route.name === 'support' ? 'page' : undefined}>
          Support Copilot
        </a>
        <a className="nav-link" href={href({ name: 'rough' })} aria-current={route.name === 'rough' ? 'page' : undefined}>
          Rough Edges
        </a>
        <a className="nav-link" href={href({ name: 'rollout' })} aria-current={route.name === 'rollout' ? 'page' : undefined}>
          Rollout Tracker
        </a>
        <a className="nav-link" href={href({ name: 'recipes' })} aria-current={route.name === 'recipes' ? 'page' : undefined}>
          Recipes
        </a>
        <div className="nav-group label">Accounts</div>
        {accounts.map((a) => {
          const current = (route.name === 'account' || route.name === 'claim' || route.name === 'recap' || route.name === 'triage' || route.name === 'coaching') && route.id === a.id;
          return (
            <a key={a.id} className="nav-link" href={href({ name: 'account', id: a.id })} aria-current={current ? 'page' : undefined}>
              <span className={`dot dot-${a.status}`} aria-hidden="true" />
              <span>
                {a.name}
                <span className="sr-only"> ({a.status.replace('_', ' ')})</span>
              </span>
            </a>
          );
        })}
      </nav>
    </aside>
  );
}
