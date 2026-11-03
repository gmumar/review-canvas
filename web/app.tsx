import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, getGroups, getReading, getScreen, getStack, postSelect, type Scope, type Crumb, type GroupsDto, type LayersParam, type ReadingDto, type ReadingOrder, type Screen, type StackDto } from './api.ts';
import { subscribe } from './events.ts';
import { applyEvent, emptyLive } from './live.ts';
import { NodePanel } from './panels/NodePanel.tsx';
import type { Part } from '../src/view/screen.ts';
import { partDetail, stepDetail, type Detail } from './screens/focus-step.ts';
import { effectiveLayers } from './layers.ts';
import { CardsView, labelOf, parseMore } from './screens/CardsView.tsx';
import { FocusView } from './screens/FocusView.tsx';
import { FlowView } from './screens/FlowView.tsx';
import { flowId, labelOfSymbol } from './screens/flow-chain.ts';
import { layoutCards, type CardsLayout } from './screens/cards-layout.ts';
import { createScreenCache, screenKey, type CachedScreen } from './screens/screen-cache.ts';
import { escAction, shouldHandleKey } from './keys.ts';
import { parentOf, useRoute } from './router.ts';
import { Drawer } from './shell/Drawer.tsx';
import { Rail, type RailPanel } from './shell/Rail.tsx';
import { RailDrawer, stepTitle } from './shell/RailDrawer.tsx';
import { move, onStepScreen, startNav, stepTarget, type StepNav } from './steps/step-nav.ts';
import { orderSteps, readSeen, stepsInView, writeSeen } from './steps/step-state.ts';
import { TopBar } from './shell/TopBar.tsx';

export const UNAUTHORISED = 'Not authorised — restart review-canvas serve';
const ROOT_CRUMBS: Crumb[] = [{ id: 'root', label: 'All changes' }];

export function App() {
  const [stack, setStack] = useState<StackDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layer, setLayer] = useState<LayersParam>('stack');
  const [earlier, setEarlier] = useState(false);
  const [scope, setScopeState] = useState<Scope>(() => { try { return localStorage.getItem('rc-scope') === 'all' ? 'all' : 'changes'; } catch { return 'changes'; } });
  const setScope = (v: Scope): void => { setScopeState(v); try { localStorage.setItem('rc-scope', v); } catch { /* the choice just isn't remembered */ } };
  const layers = effectiveLayers(layer, earlier);
  const [route, setRoute] = useRoute();
  const [rail, setRail] = useState<RailPanel | null>(null);
  const [order, setOrder] = useState<ReadingOrder>('steps');
  const [nav, setNav] = useState<StepNav | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [groups, setGroups] = useState<GroupsDto | null>(null);
  const [groupsFor, setGroupsFor] = useState<string | null>(null); // the layers `groups` was fetched for
  const restart = useRef(false); // a layer change in step mode waits for the new step list
  const [reading, setReading] = useState<ReadingDto | null>(null);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [litState, setLitState] = useState<{ ids: Set<string>; at: string } | null>(null); // `at`: the route it was set on
  const [refresh, setRefresh] = useState(0);
  const [live, setLive] = useState(emptyLive);
  const [connected, setConnected] = useState(false);
  const [clearRev, setClearRev] = useState(0); // bumped to reset the panels' own pick state
  const cache = useRef(createScreenCache());
  const [cur, setCur] = useState<{ key: string; value: CachedScreen } | null>(null);
  const [fail, setFail] = useState<{ key: string; message: string } | null>(null);
  const lastCrumbs = useRef<Crumb[]>(ROOT_CRUMBS);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    getStack().then(setStack, (e: unknown) => setError(e instanceof ApiError && e.status === 401 ? UNAUTHORISED : String(e instanceof Error ? e.message : e)));
  }, []);

  // Annotations change card text: what was cached stays on screen but is stale, and is refetched when next visited
  // (the current screen at once). Declared before the fetch so the flag is set when the fetch effect checks it.
  useEffect(() => { cache.current.markStale(); }, [refresh]);
  // A cache hit renders at once (below); this effect fetches what is missing or stale.
  const key = screenKey(route.at, layers, route.page, order, scope);
  const flow = flowId(route.at); // a flow route has no screen of its own
  useEffect(() => {
    if (flow !== null || !cache.current.isStale(key)) return;
    let alive = true;
    getScreen(route.at, layers, route.page, order, scope).then(async (screen: Screen) => {
      const layout: CardsLayout | null = screen.kind === 'cards' ? await layoutCards(screen) : null;
      if (!alive) return;
      const old = cache.current.get(key);
      // Same data as before: keep the object, so nothing downstream re-renders or refits.
      const value = old && JSON.stringify(old.screen) === JSON.stringify(screen) ? old : { screen, layout };
      cache.current.set(key, value);
      setCur({ key, value }); setFail(null);
    }, (e: unknown) => {
      if (!alive) return;
      setFail({ key, message: e instanceof ApiError && e.status === 401 ? UNAUTHORISED : e instanceof Error ? e.message : String(e) });
    });
    return () => { alive = false; };
  }, [key, route.at, route.page, layers, order, scope, refresh, attempt, flow]);
  const shown = useMemo(() => (flow !== null ? null : cache.current.get(key) ?? (cur?.key === key ? cur.value : null)), [key, cur, flow]);
  if (shown) lastCrumbs.current = shown.screen.crumbs;
  const baseCrumbs = flow !== null
    ? [...lastCrumbs.current.filter((c) => c.id !== route.at), { id: route.at, label: `Flow: ${labelOfSymbol(flow)}` }]
    : shown?.screen.crumbs ?? lastCrumbs.current;
  const crumbs = baseCrumbs.map((c) => ({ ...c, label: labelOf(c.id, c.label) }));

  useEffect(() => subscribe((e) => { setLive((s) => applyEvent(s, e)); setConnected(true); }, setConnected), []);
  // Refetch the screen and panels only after annotation events, coalescing bursts.
  useEffect(() => { const t = setTimeout(() => setRefresh(live.viewRev), 300); return () => clearTimeout(t); }, [live.viewRev]);
  useEffect(() => {
    let alive = true;
    getGroups(layers, scope).then((g) => { if (alive) { setGroups(g); setGroupsFor(layers); } }, () => { /* the step list stays as it was */ });
    return () => { alive = false; };
  }, [layers, scope, refresh]);
  // A different layer view is a different step list: once it arrives, step mode goes to its step 1, or ends.
  useEffect(() => { if (nav !== null) restart.current = true; }, [layers]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (order === 'steps') { setReading(null); return; }
    let alive = true;
    getReading(order).then((r) => { if (alive) setReading(r); }, () => { /* keep the last order */ });
    return () => { alive = false; };
  }, [order, refresh]);
  useEffect(() => { if (stack) setSeen(readSeen(stack.head)); }, [stack]);
  useEffect(() => { setDetail(null); }, [route.at]);

  const names = useMemo(() => new Map((groups?.groups ?? []).flatMap((g) => g.items.map((i) => [i.id, i.name] as const))), [groups]);
  // Only the steps in the current layer view are counted, listed and walked.
  const viewSteps = useMemo(() => {
    const layersOf = new Map((groups?.groups ?? []).flatMap((g) => g.items.map((i) => [i.id, i.layers] as const)));
    return orderSteps(stepsInView(groups?.steps ?? [], layersOf, layers), order === 'steps' ? null : reading?.steps ?? null);
  }, [groups, layers, order, reading]);
  const navNow: StepNav | null = nav !== null && viewSteps.length > 0 ? { index: Math.min(nav.index, viewSteps.length - 1), total: viewSteps.length } : null;
  const step = navNow !== null ? viewSteps[navNow.index] : undefined;

  // A highlight belongs to the screen it was set on (a step's, or a spec pick): leave that screen and it is gone.
  const lit = litState !== null && litState.at === route.at ? litState.ids : null;
  const setLit = useCallback((ids: Set<string> | null, at: string = route.at) => setLitState(ids === null ? null : { ids, at }), [route.at]);
  const clearHighlight = useCallback(() => { setLitState(null); setClearRev((n) => n + 1); }, []);
  const go = useCallback((at: string, page = 0) => setRoute({ at, page }), [setRoute]);
  const goStep = useCallback((i: number) => {
    const st = viewSteps[i];
    if (!st) return;
    const t = stepTarget(st);
    go(t.at, t.page);
    setLit(t.lit, t.at);
  }, [viewSteps, go, setLit]);
  const start = (): void => {
    const n = startNav(viewSteps);
    if (n === null) return;
    setNav(n); goStep(0);
  };
  const walk = (delta: 1 | -1): void => {
    if (navNow === null) return;
    const n = move(navNow, delta);
    if (n.index === navNow.index) return;
    setNav(n); goStep(n.index);
  };
  const pickStep = (i: number): void => {
    if (navNow !== null) setNav({ index: i, total: navNow.total });
    goStep(i);
  };
  const exitSteps = (): void => { setNav(null); setLit(null); };
  useEffect(() => {
    if (!restart.current || groupsFor !== layers) return;
    restart.current = false;
    if (viewSteps.length > 0) { setNav({ index: 0, total: viewSteps.length }); goStep(0); } else exitSteps();
  }); // eslint-disable-line react-hooks/exhaustive-deps
  // Stepping onto a part of a large function opens the detail drawer at that part's lines.
  // `opened` remembers where it already did, so closing the drawer by hand sticks until the step or screen changes.
  const opened = useRef<string | null>(null);
  const focusShown = shown?.screen.kind === 'focus' ? shown.screen : null;
  useEffect(() => {
    if (navNow === null || step === undefined || focusShown === null || step.at !== focusShown.at) { opened.current = null; return; }
    const mark = `${step.id}|${focusShown.at}`;
    if (opened.current === mark) return;
    opened.current = mark;
    const d = stepDetail(focusShown.focus, focusShown.focus.parts, step.id);
    if (d !== null) setDetail(d);
  }, [navNow !== null, step?.id, step?.at, focusShown]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleSeen = (key: string): void => {
    if (!stack) return;
    const next = new Set(seen);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSeen(next); writeSeen(stack.head, next);
  };

  // Esc: an open drawer closes first, then an open rail drawer, then the screen goes up a level.
  // Arrow keys walk the steps while the step bar is on. Neither applies while typing in a field.
  const keyState = useRef({ detail: false, rail: false, at: 'root', page: 0, up: null as string | null, nav: false, walk });
  keyState.current = { detail: detail !== null, rail: rail !== null, at: route.at, page: route.page, up: parentOf(crumbs, route.at), nav: navNow !== null, walk };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!shouldHandleKey(e.target as HTMLElement | null)) return;
      const k = keyState.current;
      if (e.key === 'Escape') {
        const act = escAction({ detail: k.detail, rail: k.rail, page: k.page, canGoUp: k.up !== null });
        if (act === 'drawer') setDetail(null);
        else if (act === 'rail') setRail(null);
        else if (act === 'page') go(k.at, k.page - 1);
        else if (act === 'up') { clearHighlight(); go(k.up!); }
        else clearHighlight();
      } else if (k.nav) {
        if (e.key === 'ArrowRight') k.walk(1); else if (e.key === 'ArrowLeft') k.walk(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clearHighlight, go]);

  const trace = useCallback((start: string, dir: 'forward' | 'backward') => setRoute({ at: `flow:${start}`, page: 0, dir }), [setRoute]);
  const open = useCallback((id: string) => {
    const more = parseMore(id);
    if (more) { go(more.at, more.page); return; }
    go(id);
    if (id.startsWith('sym:')) postSelect([id]).catch(() => { /* selection is advisory */ });
  }, [go]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (stack === null) return <div className="placeholder">Loading…</div>;

  const focus = shown?.screen.kind === 'focus' ? shown.screen.focus : null;
  const focusId = focus?.id ?? '';
  const openPart = (p: Part, number: number): void => {
    if (focus === null) return;
    setDetail(partDetail(focus, p, number));
  };
  return (
    <div className="app">
      <TopBar crumbs={crumbs} onCrumb={(at) => go(at)} layers={layers} prs={stack.layers.map((l) => l.index)} earlier={earlier}
        onLayers={(l) => { if (l !== layer) { setLayer(l); setEarlier(false); } }} onEarlier={setEarlier} scope={scope} onScope={setScope}
        stepBar={navNow !== null && step ? { index: navNow.index, total: navNow.total, title: stepTitle(step, names) } : null}
        steps={viewSteps.length} onStart={start} onPrev={() => walk(-1)} onNext={() => walk(1)} onExitSteps={exitSteps} />
      <div className="shell">
        <Rail open={rail} onOpen={setRail} />
        <div className="main"><div className="main-panel">
          <span className={`rc-live${connected ? ' on' : ''}`} role="status" aria-label={connected ? 'live' : 'offline'} title={connected ? 'live' : 'offline'}>● {connected ? 'live' : 'offline'}</span>
          {step?.after != null && onStepScreen(step, route) && <p className="after-step"><strong>After this step:</strong> {step.after}</p>}
          {flow !== null
            ? <FlowView start={flow} dir={route.dir ?? 'forward'} onOpen={open} rev={refresh} />
            : shown?.screen.kind === 'cards' && shown.layout
            ? <CardsView screen={shown.screen} layout={shown.layout} lit={lit} onOpen={open} onStub={go} layersKey={layers} />
            : shown?.screen.kind === 'focus'
              ? <FocusView screen={shown.screen} lit={lit} stepId={navNow !== null ? step?.id ?? null : null} onOpen={open} onPart={openPart} onDetails={() => { if (focus) setDetail({ id: focus.id, title: focus.label }); }} onTrace={(d) => trace(focusId, d)} />
              : fail?.key === key
                ? <div className="screen-error" role="alert"><strong>Could not load this screen.</strong><p>{fail.message}</p><div className="err-actions"><button className="retry" onClick={() => { setFail(null); setAttempt((n) => n + 1); }}>Retry</button>{route.at !== 'root' && <button className="retry" onClick={() => go('root')}>Back to all changes</button>}</div></div>
                : <div className="placeholder">Loading…</div>}
        </div></div>
      </div>
      {rail !== null && (
        <RailDrawer panel={rail} steps={viewSteps} groups={groups?.groups ?? []} current={navNow?.index ?? -1} seen={seen} order={order} onOrder={setOrder}
          onToggleSeen={toggleSeen} onPick={pickStep} focusId={focusId} clearRev={clearRev} onLit={(ids) => setLit(ids)}
          onFlow={(start) => trace(start, 'forward')} onClose={() => setRail(null)} />
      )}
      {detail !== null && (
        <Drawer title={detail.title} {...(detail.tag !== undefined ? { tag: detail.tag } : {})} onClose={() => setDetail(null)}>
          <NodePanel id={detail.id} {...(detail.range ? { range: detail.range } : {})} stepIndex={(key) => viewSteps.findIndex((x) => x.key === key)} onStep={pickStep} />
        </Drawer>
      )}
    </div>
  );
}
