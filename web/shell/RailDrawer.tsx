import { useEffect, useState } from 'react';
import { getPaths, getTests, type GroupDto, type PathsDto, type ReadingOrder, type StepDto, type StoryDto, type TestsDto } from '../api.ts';
import { SpecPanel } from '../panels/SpecPanel.tsx';
import { AgentPanel } from '../agent/AgentPanel.tsx';
import type { RailPanel } from './Rail.tsx';

export const ORDERS: ReadingOrder[] = ['steps', 'spec', 'tests-first', 'by-pr'];

const symName = (id: string): string => id.replace(/^[a-z]+:/, '').replace(/^[^#]*#/, '').replace(/:[a-z]+(~\d+)?$/, '');

/** A step's title: the agent's title, else the story sentence, else the names of its items. Backticks are dropped. */
export function stepTitle(s: StepDto, names: Map<string, string>): string {
  return s.title ?? (s.text ? s.text.replace(/`/g, '') : s.items.map((id) => names.get(id) ?? symName(id)).join(', '));
}

/** Story text with its `code` spans. */
export function StoryText({ text }: { text: string }) {
  return <>{text.split('`').map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))}</>;
}

/** The heading over a run of steps: the story's title, or "Also changed" for the tail. */
export function storyLabel(s: StepDto, stories: StoryDto[]): string | null {
  if (s.story === undefined) return null;
  return s.story < 0 ? 'Also changed' : stories[s.story]?.title ?? null;
}

export interface StepsBodyProps {
  steps: StepDto[];
  stories: StoryDto[];
  groups: GroupDto[];
  /** Index of the step the step bar is on, or -1. */
  current: number;
  seen: Set<string>;
  order: ReadingOrder;
  onOrder: (o: ReadingOrder) => void;
  onToggleSeen: (key: string) => void;
  onPick: (index: number) => void;
}

function StepsBody({ steps, stories, groups, current, seen, order, onOrder, onToggleSeen, onPick }: StepsBodyProps) {
  const names = new Map<string, string>();
  const groupOf = new Map<string, GroupDto>();
  for (const g of groups) { groupOf.set(g.id, g); for (const i of g.items) names.set(i.id, i.name); }
  let lastGroup = '';
  return (
    <>
      <label className="rd-order">Reading order
        <select value={order} onChange={(e) => onOrder(e.target.value as ReadingOrder)}>
          {ORDERS.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      </label>
      {steps.length === 0 && <p className="rc-missing rd-pad">No steps in this view.</p>}
      <ol className="rd-steps">
        {steps.map((s, i) => {
          // Story steps head each story; hand-made steps without one fall back to their group.
          const g = groupOf.get(s.group);
          const label = storyLabel(s, stories) ?? (g !== undefined ? (g.title ?? g.class) : '');
          const run = s.story !== undefined ? `story:${s.story}` : `group:${s.group}`;
          const head = label !== '' && run !== lastGroup ? label : null;
          lastGroup = run;
          const done = seen.has(s.key);
          return (
            <li key={s.key}>
              {head !== null && <div className="rd-group">{head}</div>}
              <div className={`rd-step${i === current ? ' cur' : ''}`}>
                <button className="rd-tick" aria-pressed={done} aria-label={done ? 'Seen: mark as not seen' : 'Mark as seen'} onClick={() => onToggleSeen(s.key)}>
                  {done && <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M2.5 6.5 5 9l4.5-5.5" /></svg>}
                </button>
                <button className="rd-step-main" aria-current={i === current ? 'step' : undefined} onClick={() => onPick(i)}>
                  <span className="rd-n">{i + 1}</span>
                  <span className="rd-t">
                    {s.title ?? (s.text ? <StoryText text={s.text} /> : stepTitle(s, names))}
                    {s.title !== null && s.text && <span className="rd-story"><StoryText text={s.text} /></span>}
                  </span>
                  <span className="rd-l">{s.lines} {s.lines === 1 ? 'line' : 'lines'}</span>
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** Entry paths to the focused function, and the tests that reach it. Choosing a path opens the flow from its entry. */
function FlowsBody({ id, onFlow }: { id: string; onFlow: (start: string) => void }) {
  const [paths, setPaths] = useState<PathsDto | null>(null);
  const [tests, setTests] = useState<TestsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (id === '') return;
    let live = true;
    setPaths(null); setTests(null); setError(null);
    Promise.all([getPaths(id), getTests(id)]).then(
      ([p, t]) => { if (live) { setPaths(p); setTests(t); } },
      (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [id]);
  if (id === '') return <p className="rc-missing rd-pad">Open a function to see how you get to it.</p>;
  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (paths === null || tests === null) return <div className="placeholder">Loading…</div>;
  return (
    <div className="rd-pad">
      <h3 className="rd-h">How do you get here</h3>
      {paths.paths.length === 0 && <p className="rc-missing">No entry point reaches this.</p>}
      <ul className="rd-paths">
        {paths.paths.map((p, i) => (
          <li key={i}>
            <button className="rd-path" onClick={() => onFlow(p.nodes[0]!)}>
              {p.nodes.map((n, j) => <span key={j}>{j > 0 && ' → '}{symName(n)}</span>)}
              {p.trust !== 'certain' && <span className="rc-meta"> ({p.trust})</span>}
            </button>
          </li>
        ))}
      </ul>
      <h3 className="rd-h">Tested by <span className="rc-meta">(likely)</span></h3>
      {tests.tests.length === 0 ? <p className="rc-missing">No test reaches this</p> : <ul>{tests.tests.map((t) => <li key={t}>{t}</li>)}</ul>}
    </div>
  );
}

export interface RailDrawerProps extends StepsBodyProps {
  panel: RailPanel;
  /** The function on screen, for the Flows panel; empty when none. */
  focusId: string;
  clearRev: number;
  onLit: (nodes: Set<string> | null) => void;
  onFlow: (start: string) => void;
  onClose: () => void;
}

const TITLES: Record<RailPanel, string> = { steps: 'Steps', spec: 'Spec', flows: 'Flows and paths', agent: 'Agent' };

/** The left overlay opened from the rail. */
export function RailDrawer(p: RailDrawerProps) {
  return (
    <nav className="rail-drawer" aria-label={TITLES[p.panel]}>
      <div className="drawer-head">
        <span className="drawer-title">{TITLES[p.panel]}</span>
        <button className="drawer-btn" aria-label="Close" onClick={p.onClose}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" /></svg>
        </button>
      </div>
      <div className="drawer-body">
        {p.panel === 'steps' && <StepsBody {...p} />}
        {p.panel === 'spec' && <SpecPanel resetKey={p.clearRev} onPick={p.onLit} highlight={[]} />}
        {p.panel === 'agent' && <AgentPanel />}
        {p.panel === 'flows' && <FlowsBody id={p.focusId} onFlow={p.onFlow} />}
      </div>
    </nav>
  );
}
