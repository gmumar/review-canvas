import { useCallback, useSyncExternalStore } from 'react';

/** `page` is the API's 0-based page number. */
export interface Route { at: string; page: number }

const ROOT: Route = { at: 'root', page: 0 };

/** '#/sym%3Aabc?page=2' → {at:'sym:abc', page:2}; '' → root, page 0. */
export function parseHash(hash: string): Route {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  const rest = body.startsWith('/') ? body.slice(1) : body;
  const q = rest.indexOf('?');
  const rawAt = q < 0 ? rest : rest.slice(0, q);
  let at: string;
  try { at = decodeURIComponent(rawAt); } catch { return { ...ROOT }; }
  let page = 0;
  if (q >= 0) {
    const p = new URLSearchParams(rest.slice(q + 1)).get('page');
    if (p !== null && /^\d+$/.test(p) && Number.isSafeInteger(Number(p))) page = Number(p);
  }
  if (at === '') at = ROOT.at;
  return { at, page };
}

export function toHash(r: Route): string {
  return `#/${encodeURIComponent(r.at)}${r.page > 0 ? `?page=${r.page}` : ''}`;
}

/** The previous crumb, or null at the root (or when `at` is not among the crumbs). */
export function parentOf(crumbs: { id: string }[], at: string): string | null {
  const i = crumbs.findIndex((c) => c.id === at);
  return i > 0 ? crumbs[i - 1]!.id : null;
}

const subscribe = (cb: () => void): (() => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};
const snapshot = (): string => window.location.hash;

/** The current route, kept in location.hash so back and forward work. */
export function useRoute(): [Route, (r: Route) => void] {
  const hash = useSyncExternalStore(subscribe, snapshot, () => '');
  const setRoute = useCallback((r: Route) => { window.location.hash = toHash(r); }, []);
  // parseHash returns a fresh object; callers key effects on route.at and route.page.
  return [parseHash(hash), setRoute];
}
