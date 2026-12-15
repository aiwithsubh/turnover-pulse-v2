import { useEffect, useState } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'triage'; id?: string }
  | { name: 'ops' }
  | { name: 'support' }
  | { name: 'rough' }
  | { name: 'rollout' }
  | { name: 'recipes' }
  | { name: 'coaching'; id: string }
  | { name: 'account'; id: string }
  | { name: 'claim'; id: string; findingId: string }
  | { name: 'recap'; id: string }
  | { name: 'notfound'; path: string };

export function parseHash(hash: string): Route {
  const path = decodeURIComponent(hash.replace(/^#/, '')).replace(/\/+$/, '') || '/';
  if (path === '/' || path === '') return { name: 'home' };
  if (path === '/triage') return { name: 'triage' };
  if (path === '/ops') return { name: 'ops' };
  if (path === '/support') return { name: 'support' };
  if (path === '/rough-edges') return { name: 'rough' };
  if (path === '/rollout') return { name: 'rollout' };
  if (path === '/recipes') return { name: 'recipes' };
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'account' && parts[1]) {
    if (parts.length === 2) return { name: 'account', id: parts[1] };
    if (parts[2] === 'claim' && parts[3] && parts.length === 4) return { name: 'claim', id: parts[1], findingId: parts[3] };
    if (parts[2] === 'triage' && parts.length === 3) return { name: 'triage', id: parts[1] };
    if (parts[2] === 'coaching' && parts.length === 3) return { name: 'coaching', id: parts[1] };
    if (parts[2] === 'recap' && parts.length === 3) return { name: 'recap', id: parts[1] };
  }
  return { name: 'notfound', path };
}

export function href(route: Route): string {
  switch (route.name) {
    case 'home':
      return '#/';
    case 'ops':
      return '#/ops';
    case 'support':
      return '#/support';
    case 'rough':
      return '#/rough-edges';
    case 'rollout':
      return '#/rollout';
    case 'recipes':
      return '#/recipes';
    case 'triage':
      return route.id ? `#/account/${route.id}/triage` : '#/triage';
    case 'coaching':
      return `#/account/${route.id}/coaching`;
    case 'account':
      return `#/account/${route.id}`;
    case 'claim':
      return `#/account/${route.id}/claim/${encodeURIComponent(route.findingId)}`;
    case 'recap':
      return `#/account/${route.id}/recap`;
    case 'notfound':
      return '#/';
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      setRoute(parseHash(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
