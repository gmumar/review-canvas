import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, getScreen, getStack, postSelect, type Crumb, type LayersParam, type ReadingOrder, type Screen, type StackDto } from './api.ts';
import { subscribe } from './events.ts';
import { applyEvent, emptyLive } from './live.ts';
import { GroupsPanel } from './panels/GroupsPanel.tsx';
import { ReadingPanel } from './panels/ReadingPanel.tsx';
import { SpecPanel } from './panels/SpecPanel.tsx';
import { effectiveLayers } from './layers.ts';
import { CardsView, labelOf, parseMore } from './screens/CardsView.tsx';
import { FocusView } from './screens/FocusView.tsx';
import { FlowView } from './screens/FlowView.tsx';
import { flowId, labelOfSymbol } from './screens/flow-chain.ts';
import { layoutCards, type CardsLayout } from './screens/cards-layout.ts';
import { createScreenCache, screenKey, type CachedScreen } from './screens/screen-cache.ts';
import { useRoute } from './router.ts';
import { Rail, type RailPanel } from './shell/Rail.tsx';
import { TopBar } from './shell/TopBar.tsx';

const ORDERS: ReadingOrder[] = ['steps', 'spec', 'tests-first', 'by-pr'];
export const UNAUTHORISED = 'Not authorised — restart review-canvas serve';
const noPart = (): void => undefined; // Task 5 opens the detail drawer here
const ROOT_CRUMBS: Crumb[] = [{ id: 'root', label: 'All changes' }];

export function App() {
  const [stack, setStack] = useState<StackDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layer, setLayer] = useState<LayersParam>('stack');
  const [earlier, setEarlier] = useState(false);
  const layers = effectiveLayers(layer, earlier);
  const [route, setRoute] = useRoute();
  const [rail, setRail] = useState<RailPanel | null>(null);
  const [order, setOrder] = useState<ReadingOrder>('steps');
  const [stepThrough, setStepThrough] = useState(false);
  const [lit, setLit] = useState<Set<string> | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [live, setLive] = useState(emptyLive);
  const [connected, setConnected] = useState(false);
  const [stepLit, setStepLit] = useState<Set<string> | null>(null);
  const [clearRev, setClearRev] = useState(0); // bumped to reset the panels' own pick state
  const cache = useRef(createScreenCache());
  const [cur, setCur] = useState<{ key: string; value: CachedScreen } | null>(null);
  const [fail, setFail] = useState<{ key: string; message: string } | null>(null);
  const lastCrumbs = useRef<Crumb[]>(ROOT_CRUMBS);
  const gen = useRef(0); // bumped when the cache is cleared; older responses must not repopulate it
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    getStack().then(setStack, (e: unknown) => setError(e instanceof ApiError && e.status === 401 ? UNAUTHORISED : String(e instanceof Error ? e.message : e)));
  }, []);

  // Annotations change card text: drop what was cached before the refresh. Declared before the fetch so the new
  // generation is in place when the fetch starts.
  useEffect(() => { cache.current.clear(); gen.current++; }, [refresh]);
  // A cache hit renders at once (below); this effect only fills the cache and the current screen.
  const key = screenKey(route.at, layers, route.page);
  const flow = flowId(route.at); // a flow route has no screen of its own
  useEffect(() => {
    if (flow !== null) return;
    let alive = true;
    const g = gen.current;
    getScreen(route.at, layers, route.page).then(async (screen: Screen) => {
      const layout: CardsLayout | null = screen.kind === 'cards' ? await layoutCards(screen) : null;
      if (!alive || g !== gen.current) return;
      const old = cache.current.get(key);
      // Same data as before: keep the object, so nothing downstream re-renders or refits.
      const value = old && JSON.stringify(old.screen) === JSON.stringify(screen) ? old : { screen, layout };
      cache.current.set(key, value);
      setCur({ key, value }); setFail(null);
    }, (e: unknown) => {
      if (!alive || g !== gen.current) return;
      setFail({ key, message: e instanceof ApiError && e.status === 401 ? UNAUTHORISED : e instanceof Error ? e.message : String(e) });
    });
    return () => { alive = false; };
  }, [key, route.at, route.page, layers, refresh, attempt, flow]);
  const shown = useMemo(() => (flow !== null ? null : cache.current.get(key) ?? (cur?.key === key ? cur.value : null)), [key, cur, flow]);
  if (shown) lastCrumbs.current = shown.screen.crumbs;
  const baseCrumbs = flow !== null
    ? [...lastCrumbs.current.filter((c) => c.id !== route.at), { id: route.at, label: `Flow: ${labelOfSymbol(flow)}` }]
    : shown?.screen.crumbs ?? lastCrumbs.current;
  const crumbs = baseCrumbs.map((c) => ({ ...c, label: labelOf(c.id, c.label) }));

  useEffect(() => subscribe((e) => { setLive((s) => applyEvent(s, e)); setConnected(true); }, setConnected), []);
  // Refetch the screen and panels only after annotation events, coalescing bursts.
  useEffect(() => { const t = setTimeout(() => setRefresh(live.viewRev), 300); return () => clearTimeout(t); }, [live.viewRev]);
  useEffect(() => { setLit(null); if (stepThrough) setRail('steps'); }, [stepThrough]);

  const clearHighlight = useCallback(() => { setLit(null); setClearRev((n) => n + 1); }, []);
  useEffect(() => {
    if (stepThrough) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') clearHighlight(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepThrough, clearHighlight]);

  const go = useCallback((at: string, page = 0) => setRoute({ at, page }), [setRoute]);
  const trace = useCallback((start: string, dir: 'forward' | 'backward') => setRoute({ at: `flow:${start}`, page: 0, dir }), [setRoute]);
  const open = useCallback((id: string) => {
    const more = parseMore(id);
    if (more) { go(more.at, more.page); return; }
    go(id);
    if (id.startsWith('sym:')) postSelect([id]).catch(() => { /* selection is advisory */ });
  }, [go]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (stack === null) return <div className="placeholder">Loading…</div>;

  const activeLit = stepThrough ? stepLit : lit;
  const focusId = shown?.screen.kind === 'focus' ? shown.screen.focus.id : '';
  return (
    <div className="app">
      <TopBar crumbs={crumbs} onCrumb={(at) => go(at)} layers={layers} prs={stack.layers.map((l) => l.index)} earlier={earlier}
        onLayers={(l) => { if (l !== layer) { setLayer(l); setEarlier(false); } }} onEarlier={setEarlier}
        stepBar={null} steps={stack.steps} onStart={() => setStepThrough(true)} onPrev={() => undefined} onNext={() => undefined} onExitSteps={() => setStepThrough(false)} />
      <div className="shell">
        <Rail open={rail} onOpen={setRail} />
        {rail !== null && (
          <nav className="drawer-plain" aria-label={rail === 'steps' ? 'Steps' : rail === 'spec' ? 'Spec' : 'Flows and paths'}>
            {rail === 'steps' && <>
              <div className="legacy-bar">
                <label>Reading order
                  <select value={order} onChange={e => setOrder(e.target.value as ReadingOrder)}>
                    {ORDERS.map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                </label>
                <label><input type="checkbox" checked={stepThrough} onChange={e => setStepThrough(e.target.checked)} /> Step through</label>
                {lit !== null && !stepThrough && <button onClick={clearHighlight}>Clear highlight</button>}
              </div>
              <GroupsPanel resetKey={clearRev} onOpen={open} rev={refresh} headSha={stack.head} view={null} stepThrough={stepThrough} onLit={stepThrough ? setStepLit : setLit} onFit={() => undefined} />
              <ReadingPanel order={order} rev={refresh} resetKey={clearRev} onPick={(id, items) => {
                if (id === null) { setLit(null); return; }
                setLit(new Set(items)); open(id);
              }} />
            </>}
            {rail === 'spec' && <SpecPanel resetKey={clearRev} onPick={setLit} highlight={[]} />}
            {rail === 'flows' && <div className="placeholder">Flows and paths return on the focus screen.</div>}
          </nav>
        )}
        <div className="main"><div className="main-panel">
          <span className={`rc-live${connected ? ' on' : ''}`} role="status" aria-label={connected ? 'live' : 'offline'} title={connected ? 'live' : 'offline'}>● {connected ? 'live' : 'offline'}</span>
          {flow !== null
            ? <FlowView start={flow} dir={route.dir ?? 'forward'} onOpen={open} />
            : shown?.screen.kind === 'cards' && shown.layout
            ? <CardsView screen={shown.screen} layout={shown.layout} lit={activeLit} onOpen={open} onStub={go} layersKey={layers} />
            : shown?.screen.kind === 'focus'
              ? <FocusView screen={shown.screen} lit={activeLit} onOpen={open} onPart={noPart} onTrace={(d) => trace(focusId, d)} />
              : fail?.key === key
                ? <div className="screen-error" role="alert"><strong>Could not load this screen.</strong><p>{fail.message}</p><div className="err-actions"><button className="retry" onClick={() => { setFail(null); setAttempt((n) => n + 1); }}>Retry</button>{route.at !== 'root' && <button className="retry" onClick={() => go('root')}>Back to all changes</button>}</div></div>
                : <div className="placeholder">Loading…</div>}
        </div></div>
      </div>
    </div>
  );
}
