import { useCallback, useSyncExternalStore } from 'react';

/**
 * What the canvas shows, kept in location.hash so browser back and forward work.
 * `open`: boxes the reviewer opened. `keep`: boxes held open (a step, a function and its neighbours, a trace).
 * `at`: the last box clicked, for the breadcrumb. `trace`: the keep set is a trace, so its links animate as a flow.
 */
export interface Route { open: string[]; keep: string[]; at: string | null; trace?: boolean }

/** The server takes at most this many ids per list. */
export const MAX_IDS = 50;

export const EMPTY_ROUTE: Route = { open: [], keep: [], at: null };

const list = (v: string | null): string[] => (v === null || v === '' ? [] : [...new Set(v.split(','))].filter((s) => s !== '').slice(0, MAX_IDS));

/** '#/?open=dir%3Asrc,area%3Ax&keep=sym%3Aa&at=dir%3Asrc' → {open, keep, at}; '' → nothing open. */
export function parseHash(hash: string): Route {
  const q = hash.indexOf('?');
  if (q < 0) return { ...EMPTY_ROUTE, open: [], keep: [] };
  const params = new URLSearchParams(hash.slice(q + 1));
  const at = params.get('at');
  const keep = list(params.get('keep'));
  return { open: list(params.get('open')), keep, at: at === null || at === '' ? null : at, ...(params.get('trace') === '1' && keep.length > 0 ? { trace: true } : {}) };
}

export function toHash(r: Route): string {
  const p = new URLSearchParams();
  if (r.open.length > 0) p.set('open', r.open.join(','));
  if (r.keep.length > 0) p.set('keep', r.keep.join(','));
  if (r.at !== null) p.set('at', r.at);
  if (r.trace === true && r.keep.length > 0) p.set('trace', '1');
  const q = p.toString();
  return q === '' ? '#/' : `#/?${q}`;
}

const subscribe = (cb: () => void): (() => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};
const snapshot = (): string => window.location.hash;

/** The current route. Setting it adds a history entry, so back undoes one click. */
export function useRoute(): [Route, (r: Route) => void] {
  const hash = useSyncExternalStore(subscribe, snapshot, () => '');
  const setRoute = useCallback((r: Route) => { window.location.hash = toHash(r); }, []);
  return [parseHash(hash), setRoute];
}
