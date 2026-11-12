import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type SearchHit, getAgent, getHidden, postHidden, getGroups, getReading, getScreen, getStack, getTrace, getTree, postSelect, type GroupsDto, type LayersParam, type ReadingDto, type ReadingOrder, type StackDto, type TreeDto, type TreeNode } from './api.ts';
import { subscribe } from './events.ts';
import { applyEvent, emptyLive } from './live.ts';
import { NodePanel } from './panels/NodePanel.tsx';
import { TraceRow, type Hop } from './panels/TraceRow.tsx';
import { effectiveLayers } from './layers.ts';
import { clickBox, collapseTo, escape, keepFunction, setKeep } from './canvas2/open-state.ts';
import { TreeCanvas } from './canvas2/TreeCanvas.tsx';
import { KIND_NAME } from './canvas2/box-kind.ts';
import { KindIcon } from './canvas2/KindIcon.tsx';
import { escAction, isSearchKey, shouldHandleKey } from './keys.ts';
import { SearchBox } from './shell/SearchBox.tsx';
import { MAX_IDS, parseHash, useRoute, type Route } from './router.ts';
import { Drawer } from './shell/Drawer.tsx';
import { bubbleOn, clearBubble, noBubble, seedBubble, type Bubble } from './agent/bubble.ts';
import { agentStateOf } from './agent/progress.ts';
import { applyHidden } from './canvas2/hide.ts';
import { HiddenChip } from './shell/HiddenChip.tsx';
import { back as histBack, canBack, canForward, emptyHistory, forward as histForward, visit, type DetailEntry } from './shell/detail-history.ts';
import type { AgentState } from './api.ts';
import { Rail, type RailPanel } from './shell/Rail.tsx';
import { RailDrawer, StoryText, stepTitle, storyLabel } from './shell/RailDrawer.tsx';
import { move, startNav, type StepNav } from './steps/step-nav.ts';
import { FlowPicker } from './steps/FlowPicker.tsx';
import { flowsOf, inFlow, nextFlow } from './steps/flows.ts';
import { orderSteps, readSeen, stepsInView, writeSeen } from './steps/step-state.ts';
import { TopBar } from './shell/TopBar.tsx';

export const UNAUTHORISED = 'Not authorised — restart review-canvas serve';
const ROOT_LABEL = 'All changes';
const NO_HOPS: Hop[] = [];
/** Callers and callees, each, that a function click keeps open on the canvas. */
const KEEP_NEIGHBOURS = 6;

/** What the detail drawer shows: a function. */
interface Detail {
  id: string; title: string;
  /** The code that uses it and what it uses; null until loaded. */
  users: Hop[] | null; uses: Hop[] | null;
}

/** The open path of `at`, root first, for the breadcrumb. */
function crumbsOf(tree: TreeDto | null, at: string | null, rootLabel = ROOT_LABEL): { id: string; label: string }[] {
  const root = { id: 'root', label: rootLabel };
  if (tree === null || at === null) return [root];
  const by = new Map(tree.nodes.map((n) => [n.id, n]));
  const chain: { id: string; label: string }[] = [];
  for (let n = by.get(at); n !== undefined && n.id !== 'root'; n = n.parent === null ? undefined : by.get(n.parent)) chain.push({ id: n.id, label: n.label === '.' ? 'root files' : n.label });
  return [root, ...chain.reverse()];
}

export function App() {
  const [stack, setStack] = useState<StackDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layer, setLayer] = useState<LayersParam>('stack');
  const [earlier, setEarlier] = useState(false);
  const layers = effectiveLayers(layer, earlier);
  const [route, setRoute] = useRoute();
  const [rail, setRail] = useState<RailPanel | null>(null);
  const [bubble, setBubble] = useState<Bubble>(noBubble);
  const [agent, setAgent] = useState<AgentState | null>(null);
  const [order, setOrder] = useState<ReadingOrder>('steps');
  const [nav, setNav] = useState<StepNav | null>(null);
  // The flow (story) being walked, or null for all of them; `picking` shows the flow picker.
  const [flow, setFlow] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [searching, setSearching] = useState(false); // the Cmd-K box is open
  const [detail, setDetail] = useState<Detail | null>(null);
  // Files and functions opened in the drawer, for its back and forward buttons.
  const [hist, setHist] = useState(emptyHistory);
  const [pointAt, setPointAt] = useState<string | null>(null); // a call in the drawer's code under the pointer
  const [groups, setGroups] = useState<GroupsDto | null>(null);
  const [groupsFor, setGroupsFor] = useState<string | null>(null); // the layers `groups` was fetched for
  const restart = useRef(false); // a layer change in step mode waits for the new step list
  const [reading, setReading] = useState<ReadingDto | null>(null);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [refresh, setRefresh] = useState(0);
  const [live, setLive] = useState(emptyLive);
  const [connected, setConnected] = useState(false);
  const [clearRev, setClearRev] = useState(0); // bumped to reset the panels' own pick state
  // The tree with the route it was fetched for: fits and focus follow the tree that is drawn, not the route that asked for it.
  const [landed, setLanded] = useState<{ tree: TreeDto; fit: string; focus: string | null; open: string[]; keep: string[]; trace: boolean } | null>(null);
  const tree = landed?.tree ?? null;
  // Hidden canvas boxes (id -> label), saved on the server per repo.
  const [hidden, setHidden] = useState<Record<string, string>>({});
  useEffect(() => { getHidden().then((d) => setHidden(d.hidden), () => { /* nothing hidden */ }); }, []);
  const saveHidden = useCallback((change: (h: Record<string, string>) => Record<string, string>): void => {
    setHidden((h) => { const next = change(h); void postHidden(next).catch(() => { /* kept for this page only */ }); return next; });
  }, []);
  const onHide = useCallback((n: TreeNode): void => saveHidden((h) => ({ ...h, [n.id]: n.label })), [saveHidden]);
  const onUnhide = useCallback((id: string): void => saveHidden((h) => { const { [id]: _gone, ...rest } = h; return rest; }), [saveHidden]);
  const shown = useMemo(() => (landed === null ? null : applyHidden(landed.tree, new Set(Object.keys(hidden)), landed.keep)), [landed, hidden]);
  const [fail, setFail] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    getStack().then(setStack, (e: unknown) => setError(e instanceof ApiError && e.status === 401 ? UNAUTHORISED : String(e instanceof Error ? e.message : e)));
  }, []);

  // The tree for the open and kept boxes. The last tree stays on screen while the next loads, so the move can animate.
  const openKey = route.open.join(',');
  const keepKey = route.keep.join(',');
  useEffect(() => {
    let alive = true;
    getTree(route.open, route.keep, layers, route.trace === true).then((t) => {
      if (!alive) return;
      // Same data as before: keep the object, so nothing re-lays out.
      const ask = { fit: `${layers}|${keepKey}`, focus: route.at, open: route.open, keep: route.keep, trace: route.trace === true };
      setLanded((old) => ({ tree: old !== null && JSON.stringify(old.tree) === JSON.stringify(t) ? old.tree : t, ...ask }));
      setFail(null);
    }, (e: unknown) => { if (alive) setFail(e instanceof ApiError && e.status === 401 ? UNAUTHORISED : e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [openKey, keepKey, route.trace, layers, refresh, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const agentOpen = useRef(false);
  agentOpen.current = rail === 'agent';
  useEffect(() => subscribe((e) => { setLive((s) => applyEvent(s, e)); setBubble((b) => bubbleOn(b, e, agentOpen.current)); setAgent((a) => agentStateOf(a, e)); setConnected(true); }, setConnected), []);
  // A run that finished before this page loaded is not news: remember it as seen.
  useEffect(() => { getAgent().then((d) => { setBubble((b) => seedBubble(b, d.state.last?.id ?? null)); setAgent((a) => a ?? d.state); }, () => {}); }, []);
  useEffect(() => { if (rail === 'agent') setBubble(clearBubble); }, [rail]);
  // Refetch the tree and panels only after annotation events, coalescing bursts.
  useEffect(() => { const t = setTimeout(() => setRefresh(live.viewRev), 300); return () => clearTimeout(t); }, [live.viewRev]);
  useEffect(() => {
    let alive = true;
    getGroups(layers).then((g) => { if (alive) { setGroups(g); setGroupsFor(layers); } }, () => { /* the step list stays as it was */ });
    return () => { alive = false; };
  }, [layers, refresh]);
  // A different layer view is a different step list: once it arrives, step mode goes to its step 1, or ends.
  useEffect(() => { if (nav !== null) restart.current = true; }, [layers]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (order === 'steps') { setReading(null); return; }
    let alive = true;
    getReading(order).then((r) => { if (alive) setReading(r); }, () => { /* keep the last order */ });
    return () => { alive = false; };
  }, [order, refresh]);
  useEffect(() => { if (stack) setSeen(readSeen(stack.head)); }, [stack]);

  const names = useMemo(() => new Map((groups?.groups ?? []).flatMap((g) => g.items.map((i) => [i.id, i.name] as const))), [groups]);
  // Only the steps in the current layer view are counted, listed and walked.
  const allSteps = useMemo(() => {
    const layersOf = new Map((groups?.groups ?? []).flatMap((g) => g.items.map((i) => [i.id, i.layers] as const)));
    return orderSteps(stepsInView(groups?.steps ?? [], layersOf, layers), order === 'steps' ? null : reading?.steps ?? null);
  }, [groups, layers, order, reading]);
  const flows = useMemo(() => flowsOf(allSteps, groups?.stories ?? [], seen), [allSteps, groups, seen]);
  // A flow the layer view no longer holds falls back to all flows.
  const liveFlow = flow !== null && flows.some((f) => f.story === flow) ? flow : null;
  // The steps being walked: one flow's, or every flow's when none is picked.
  const viewSteps = useMemo(() => inFlow(allSteps, liveFlow), [allSteps, liveFlow]);
  const navNow: StepNav | null = nav !== null && viewSteps.length > 0 ? { index: Math.min(nav.index, viewSteps.length - 1), total: viewSteps.length } : null;
  const step = navNow !== null ? viewSteps[navNow.index] : undefined;

  // The route as it is right now, for handlers that run after an await.
  const current = (): Route => parseHash(window.location.hash);
  const clearHighlight = useCallback(() => { setRoute({ ...current(), keep: [] }); setClearRev((n) => n + 1); }, [setRoute]);

  // Step mode: the current step's items are the keep set, and the canvas fits to them.
  const goStep = useCallback((i: number, list = viewSteps) => {
    const st = list[i];
    // The step is what is in view now, not the function clicked before: let go of it, so every link of the step lights.
    if (st) setRoute({ ...setKeep(current(), st.items), at: null });
  }, [viewSteps, setRoute]);
  /** Walk one flow (or all, for null) from its first step. */
  const startFlow = (f: number | null): void => {
    const list = inFlow(allSteps, f);
    setPicking(false);
    const n = startNav(list);
    if (n === null) return;
    setFlow(f); setNav(n); goStep(0, list);
  };
  // With more than one flow, Start asks which one to review.
  const start = (): void => { if (flows.length > 1) setPicking(true); else startFlow(null); };
  const following = liveFlow !== null ? nextFlow(flows, liveFlow) : null;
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
  const exitSteps = (): void => { setNav(null); setFlow(null); setPicking(false); setRoute({ ...current(), keep: [] }); };
  useEffect(() => {
    if (!restart.current || groupsFor !== layers) return;
    restart.current = false;
    if (viewSteps.length > 0) { setNav({ index: 0, total: viewSteps.length }); goStep(0); } else exitSteps();
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleSeen = (key: string): void => {
    if (!stack) return;
    const next = new Set(seen);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSeen(next); writeSeen(stack.head, next);
  };

  // Esc: an open drawer closes first, then an open rail drawer, then the keep set clears, then the deepest open box closes.
  // Arrow keys walk the steps while the step bar is on. Neither applies while typing in a field.
  const keyState = useRef({ detail: false, rail: false, nodes: [] as TreeNode[], nav: false, walk, picking: false });
  keyState.current = { detail: detail !== null, rail: rail !== null, nodes: tree?.nodes ?? [], nav: navNow !== null, walk, picking };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (isSearchKey(e)) { e.preventDefault(); setSearching((v) => !v); return; }
      if (!shouldHandleKey(e.target as HTMLElement | null)) return;
      const k = keyState.current;
      if (k.picking) { if (e.key === 'Escape') setPicking(false); return; }
      if (e.key === 'Escape') {
        const now = current();
        const act = escAction({ detail: k.detail, rail: k.rail, keep: now.keep.length > 0, open: escape({ ...now, keep: [] }, k.nodes) !== null });
        if (act === 'drawer') setDetail(null);
        else if (act === 'rail') setRail(null);
        else if (act === 'keep') clearHighlight();
        else if (act === 'close') { const next = escape(now, k.nodes); if (next) setRoute(next); }
      } else if (k.nav) {
        if (e.key === 'ArrowRight') k.walk(1); else if (e.key === 'ArrowLeft') k.walk(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clearHighlight, setRoute]);

  // A file with no functions: its whole diff in the drawer.
  const showFile = useCallback((id: string, title: string) => {
    setDetail({ id, title, users: [], uses: [] });
    postSelect([id]).catch(() => { /* selection is advisory */ });
  }, []);
  const onBox = useCallback((id: string) => {
    const nodes = keyState.current.nodes;
    // A file with no functions has nothing to open on the canvas: its whole diff opens in the drawer instead.
    const n = nodes.find((x) => x.id === id);
    if (n?.kind === 'file' && n.childCount === 0) {
      setHist((h) => visit(h, { id, title: n.label }));
      showFile(id, n.label);
      return;
    }
    setRoute(clickBox(current(), nodes, id));
  }, [setRoute, showFile]);
  // A function opens the drawer and keeps itself with its direct callers and callees expanded.
  const showFunction = useCallback((id: string, title: string) => {
    setDetail({ id, title, users: null, uses: null });
    postSelect([id]).catch(() => { /* selection is advisory */ });
    const hop = (c: { id: string; label: string }): Hop => ({ id: c.id, label: c.label });
    getScreen(id, layers).then((s) => {
      const f = s.kind === 'focus' ? s : null;
      setDetail((d) => (d?.id !== id ? d : { ...d, users: f?.callers.map(hop) ?? [], uses: f?.callees.map(hop) ?? [] }));
      // The canvas keeps only the first few of each, so a busy function does not open half the repo.
      setRoute(keepFunction(current(), id, f === null ? [] : [...f.callers.slice(0, KEEP_NEIGHBOURS), ...f.callees.slice(0, KEEP_NEIGHBOURS)].map((c) => c.id)));
    }, () => setDetail((d) => (d?.id !== id ? d : { ...d, users: [], uses: [] })));
  }, [layers, setRoute]);
  const openFunction = useCallback((id: string, title: string) => {
    setHist((h) => visit(h, { id, title }));
    showFunction(id, title);
  }, [showFunction]);
  const showEntry = useCallback((e: DetailEntry) => (e.id.startsWith('file:') ? showFile(e.id, e.title) : showFunction(e.id, e.title)), [showFile, showFunction]);
  // Back and forward re-open an entry without adding to the trail.
  const stepHistory = (dir: 'back' | 'forward'): void => {
    const next = dir === 'back' ? histBack(hist) : histForward(hist);
    if (next === hist) return;
    setHist(next);
    setPointAt(null);
    showEntry(next.items[next.at]!);
  };
  const onSymbol = useCallback((n: TreeNode) => openFunction(n.id, n.label), [openFunction]);
  // Trace: the nodes on the path join the keep set and their links animate.
  const trace = useCallback((id: string, dir: 'forward' | 'backward') => {
    getTrace(id, dir).then((p) => setRoute(setKeep(current(), p.nodes.slice(0, MAX_IDS), true)), () => { /* the canvas stays as it was */ });
  }, [setRoute]);

  // A search pick: a function opens like a click on it; a file opens on the canvas, lit, or in the drawer when it has no functions.
  const pickSearch = useCallback((h: SearchHit) => {
    setSearching(false);
    if (h.kind !== 'file') { openFunction(h.id, h.name); return; }
    setRoute({ ...setKeep(current(), [h.id]), open: [...current().open.filter((o) => o !== h.id), h.id], at: h.id });
    postSelect([h.id]).catch(() => { /* selection is advisory */ });
  }, [openFunction, setRoute]);

  const crumbs = useMemo(() => crumbsOf(tree, route.at, stack?.explore ?? ROOT_LABEL), [tree, route.at, stack?.explore]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (stack === null) return <div className="placeholder">Loading…</div>;

  return (
    <div className="app">
      <TopBar extra={<HiddenChip hidden={hidden} onShow={onUnhide} onShowAll={() => saveHidden(() => ({}))} />} crumbs={crumbs} onCrumb={(id) => { if (tree) setRoute(collapseTo(current(), tree.nodes, id)); }} layers={layers} prs={stack.layers.map((l) => l.index)} earlier={earlier}
        onLayers={(l) => { if (l !== layer) { setLayer(l); setEarlier(false); } }} onEarlier={setEarlier}
        stepBar={navNow !== null && step ? { index: navNow.index, total: navNow.total, title: stepTitle({ ...step, text: undefined }, names),
          story: liveFlow === null ? null : flows.find((f) => f.story === liveFlow)?.title ?? storyLabel(step, groups?.stories ?? []),
          nextFlow: following === null ? null : flows.find((f) => f.story === following)?.title ?? null,
          reviewed: flows.find((f) => f.story === liveFlow)?.reviewed ?? false } : null}
        explore={stack.explore} steps={allSteps.length} flows={flows.length} onStart={start} onPrev={() => walk(-1)} onNext={() => walk(1)} onExitSteps={exitSteps}
        onPickFlow={() => setPicking(true)} onNextFlow={() => startFlow(following)}
        onToggleReviewed={() => { const f = flows.find((x) => x.story === liveFlow); if (f) toggleSeen(f.key); }} />
      <div className="shell">
        <Rail badges={{ agent: bubble }} busy={{ agent: agent?.running != null }} open={rail} onOpen={setRail} searching={searching} onSearch={() => setSearching((v) => !v)} />
        <div className="main"><div className="main-panel">
          <span className={`rc-live${connected ? ' on' : ''}`} role="status" aria-label={connected ? 'live' : 'offline'} title={connected ? 'live' : 'offline'}>● {connected ? 'live' : 'offline'}</span>
          {searching && <SearchBox onPick={pickSearch} onClose={() => setSearching(false)} />}
          {picking && <FlowPicker flows={flows} current={navNow !== null ? liveFlow : -2} onPick={startFlow} onToggleReviewed={toggleSeen} onClose={() => setPicking(false)} />}
          {step?.text && <p className="story-step"><StoryText text={step.text} /></p>}
          {step?.after != null && <p className="after-step"><strong>After this step:</strong> {step.after}</p>}
          {tree !== null
            ? <TreeCanvas tree={shown!} onHide={onHide} onUnhide={onUnhide} openIds={landed!.open} focus={landed!.focus} keep={landed!.keep} onBox={onBox} onSymbol={onSymbol} fitToken={landed!.fit} trace={landed!.trace}
              lightLink={detail !== null && pointAt !== null ? { from: detail.id, to: pointAt } : null} />
            : fail !== null
              ? <div className="screen-error" role="alert"><strong>Could not load the repo.</strong><p>{fail}</p><div className="err-actions"><button className="retry" onClick={() => { setFail(null); setAttempt((n) => n + 1); }}>Retry</button></div></div>
              : <div className="placeholder">Loading…</div>}
          {tree !== null && fail !== null && <div className="canvas-warn" role="alert">{fail} <button className="retry" onClick={() => { setFail(null); setAttempt((n) => n + 1); }}>Retry</button></div>}
          <div className="legend" aria-hidden="true">
            {(['folder', 'file', 'function', 'class'] as const).map((k) => <span key={k}><KindIcon kind={k} />{KIND_NAME[k]}</span>)}
            <span><i className="lg-dot" />changed</span>
            <span><i className="lg-dot off" />unchanged</span>
            <span><i className="lg-dash" />AI-inferred link</span>
          </div>
        </div></div>
      </div>
      {rail !== null && (
        <RailDrawer panel={rail} steps={viewSteps} stories={groups?.stories ?? []} groups={groups?.groups ?? []} current={navNow?.index ?? -1} seen={seen} order={order} onOrder={setOrder}
          onToggleSeen={toggleSeen} onPick={pickStep} focusId={detail?.id ?? ''} clearRev={clearRev} onLit={(ids) => setRoute(setKeep(current(), ids === null ? [] : [...ids]))}
          onFlow={(start) => trace(start, 'forward')} onClose={() => setRail(null)} />
      )}
      {detail !== null && (
        <Drawer title={detail.title} onClose={() => { setPointAt(null); setDetail(null); }}
          nav={{ onBack: () => stepHistory('back'), onForward: () => stepHistory('forward'), canBack: canBack(hist), canForward: canForward(hist) }}>
          {!detail.id.startsWith('file:') && <TraceRow users={detail.users} uses={detail.uses}
            onJump={(h) => { setPointAt(null); openFunction(h.id, h.label); }} onHoverHop={(h) => setPointAt(h?.id ?? null)}
            // The server traces 'forward' along calls (what it uses) and 'backward' to callers (what uses it).
            onWhole={(towards) => trace(detail.id, towards === 'uses' ? 'forward' : 'backward')} />}
          <NodePanel id={detail.id} stepIndex={(key) => viewSteps.findIndex((x) => x.key === key)} onStep={pickStep}
            links={detail.uses ?? NO_HOPS} onJump={(h) => { setPointAt(null); openFunction(h.id, h.label); }} onHoverHop={(h) => setPointAt(h?.id ?? null)}
            onLight={(ids) => setRoute(setKeep(current(), ids))} agent={agent} />
        </Drawer>
      )}
    </div>
  );
}
