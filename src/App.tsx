import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Button, SidebarNav } from './components/kit';
import { ErrorBoundary } from './components/ui';
import { DEMO_MODE } from './lib/agentClient';
import { apiStatus, fetchUsage, type ApiMode, type UsageToday } from './lib/api';
import { healthScore } from './lib/score';
import { href, useRoute, type Route } from './state/router';
import { DemoProvider, useDemo } from './state/store';
import { AccountView } from './views/AccountView';
import { ClaimView } from './views/ClaimView';
import { HomeView } from './views/HomeView';
import { NotFoundView } from './views/NotFoundView';
import { RecapView } from './views/RecapView';

// The agent views (and their runbook, requests, retrieval and orchestrator code) load as separate chunks so the first paint stays small.
// They are fetched in the background right after load, so once the page has settled the app still works with the network off.
const loaders = {
  triage: () => import('./views/TriageView'),
  coaching: () => import('./views/CoachingView'),
  ops: () => import('./views/OpsView'),
  support: () => import('./views/SupportView'),
  rough: () => import('./views/RoughEdgesView'),
  rollout: () => import('./views/RolloutView'),
  recipes: () => import('./views/RecipesView'),
};
const TriageView = lazy(() => loaders.triage().then((m) => ({ default: m.TriageView })));
const CoachingView = lazy(() => loaders.coaching().then((m) => ({ default: m.CoachingView })));
const OpsView = lazy(() => loaders.ops().then((m) => ({ default: m.OpsView })));
const SupportView = lazy(() => loaders.support().then((m) => ({ default: m.SupportView })));
const RolloutView = lazy(() => loaders.rollout().then((m) => ({ default: m.RolloutView })));
const RecipesView = lazy(() => loaders.recipes().then((m) => ({ default: m.RecipesView })));
const RoughEdgesView = lazy(() => loaders.rough().then((m) => ({ default: m.RoughEdgesView })));

function preloadViews(): void {
  const go = () => Object.values(loaders).forEach((l) => void l().catch(() => undefined));
  // Right after first paint, not on a long idle timer: the sooner the chunks are cached, the sooner the app works fully offline.
  window.setTimeout(go, 200);
}

function routeKey(r: Route): string {
  return JSON.stringify(r);
}

function View({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <HomeView />;
    case 'ops':
      return <OpsView />;
    case 'support':
      return <SupportView />;
    case 'rough':
      return <RoughEdgesView />;
    case 'rollout':
      return <RolloutView />;
    case 'recipes':
      return <RecipesView />;
    case 'triage':
      return <TriageView id={route.id} />;
    case 'coaching':
      return <CoachingView id={route.id} />;
    case 'account':
      return <AccountView id={route.id} />;
    case 'claim':
      return <ClaimView id={route.id} findingId={route.findingId} />;
    case 'recap':
      return <RecapView id={route.id} />;
    case 'notfound':
      return <NotFoundView />;
  }
}

const TITLES: Record<Route['name'], string> = {
  home: 'Portfolio',
  ops: 'Ops',
  support: 'Support Copilot',
  rough: 'Rough Edges',
  rollout: 'Rollout Tracker',
  recipes: 'Recipes',
  triage: 'Triage queue',
  coaching: 'Cleaner coaching',
  account: 'Account',
  claim: 'Claim packet',
  recap: 'Weekly recap',
  notfound: 'Not found',
};

function ModeBadge({ mode }: { mode: ApiMode }) {
  if (DEMO_MODE)
    return (
      <span className="pill pill-info" data-testid="mode-badge" title="Replaying recorded model runs through the real guardrails. No network needed.">
        Demo replay
      </span>
    );
  if (mode === 'checking') return <span className="pill pill-neutral">Checking backend…</span>;
  if (mode === 'connected')
    return (
      <span className="pill pill-ok pill-mode" data-testid="mode-badge">
        <span className="dot" aria-hidden="true" />
        Worker connected
      </span>
    );
  return (
    <span className="pill pill-neutral" data-testid="mode-badge" title="Running fully in your browser. Drafts use the built-in templates.">
      Local mode
    </span>
  );
}

function Shell() {
  const route = useRoute();
  const { reset, ds } = useDemo();
  const navAccounts = useMemo(() => ds.accounts.map((a) => ({ id: a.id, name: a.name, status: healthScore(ds, a.id).status })), [ds]);
  const [mode, setMode] = useState<ApiMode>('checking');
  const [usage, setUsage] = useState<UsageToday | null>(null);

  useEffect(() => {
    preloadViews();
  }, []);

  useEffect(() => {
    let live = true;
    void apiStatus().then((m) => {
      if (!live) return;
      setMode(m);
      if (m === 'connected') void fetchUsage().then((u) => live && setUsage(u));
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    document.title = `${TITLES[route.name]} · Turnover Pulse`;
  }, [route]);

  return (
    <>
      <a className="skip-link" href="#main" onClick={(e) => {
        e.preventDefault();
        document.getElementById('main')?.focus();
      }}>
        Skip to content
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href={href({ name: 'home' })}>
            <span className="brand-name">Turnover Pulse</span>
            <span className="brand-sub">FDE command center concept for RapidEye</span>
          </a>
          <span className="spacer" />
          <ModeBadge mode={mode} />
          <Button size="sm" onClick={reset}>
            Reset demo
          </Button>
        </div>
      </header>
      <div className="layout">
        <SidebarNav route={route} accounts={navAccounts} />
        <main id="main" tabIndex={-1} className="content">
          <div className="content-inner">
            <ErrorBoundary name={route.name} resetKey={routeKey(route)}>
              <Suspense fallback={<p className="muted" role="status">Loading…</p>}>
                <View route={route} />
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      </div>
      <footer className="site">
        <div className="inner">
          <span data-testid="disclaimer">Prototype by Subhadeep Bhattacharjee · synthetic data · not an official RapidEye product.</span>
          <span className="mono">
            {usage ? `AI usage today: ${usage.calls}/${usage.cap} (${usage.llm} LLM, ${usage.fallbacks} template)` : mode === 'connected' ? 'AI usage today: —' : 'Drafts: built-in templates'}
          </span>
        </div>
      </footer>
    </>
  );
}

export function App() {
  return (
    <DemoProvider>
      <Shell />
    </DemoProvider>
  );
}
