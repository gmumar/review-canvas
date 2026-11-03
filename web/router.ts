import { useCallback, useSyncExternalStore } from 'react';

export type FlowDir = 'forward' | 'backward';
/** `page` is the API's 0-based page number; `dir` only goes with a `flow:` route. */
export interface Route { at: string; page: number; dir?: FlowDir }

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
  let dir: FlowDir | undefined;
  if (q >= 0) {
    const params = new URLSearchParams(rest.slice(q + 1));
    const p = params.get('page');
    if (p !== null && /^\d+$/.test(p) && Number.isSafeInteger(Number(p))) page = Number(p);
    const d = params.get('dir');
    if (d === 'forward' || d === 'backward') dir = d;
  }
  if (at === '') at = ROOT.at;
  return dir === undefined ? { at, page } : { at, page, dir };
}

export function toHash(r: Route): string {
  const q = [...(r.page > 0 ? [`page=${r.page}`] : []), ...(r.dir !== undefined ? [`dir=${r.dir}`] : [])];
  return `#/${encodeURIComponent(r.at)}${q.length > 0 ? `?${q.join('&')}` : ''}`;
}

/**
 * The nearest earlier crumb, or null at the root (or when `at` is not among the crumbs).
 * A skipped level (one that opens straight into the next) is passed over: stopping there would land back here.
 */
export function parentOf(crumbs: { id: string; skipped?: boolean }[], at: string): string | null {
  const i = crumbs.findIndex((c) => c.id === at);
  for (let j = i - 1; j >= 0; j--) if (crumbs[j]!.skipped !== true) return crumbs[j]!.id;
  return null;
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
