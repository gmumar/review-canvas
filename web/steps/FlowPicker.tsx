import { useEffect, useRef, useState } from 'react';
import { StoryText } from '../shell/RailDrawer.tsx';
import { firstLine, type FlowRow } from './flows.ts';
import { ReviewedMark } from './ReviewedMark.tsx';

export interface FlowPickerProps {
  flows: FlowRow[];
  /** The flow being walked, or null for all of them. */
  current: number | null;
  onPick: (flow: number | null) => void;
  /** Toggle a flow's reviewed mark (its `key`). */
  onToggleReviewed: (key: string) => void;
  onClose: () => void;
}

const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** More flows than this get a filter box. */
const FILTER_AFTER = 10;
/** A flow this small (one step, a few lines) is folded away. */
const isSmall = (f: FlowRow): boolean => f.story >= 0 && f.steps === 1 && f.lines <= 3;

/** Pick one flow to step through, or walk them all in order. */
export function FlowPicker({ flows, current, onPick, onToggleReviewed, onClose }: FlowPickerProps) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const [q, setQ] = useState('');
  const total = flows.reduce((n, f) => n + f.steps, 0);
  const done = flows.filter((f) => f.reviewed).length;
  const needle = q.trim().toLowerCase();
  const shown = needle === '' ? flows : flows.filter((f) => f.title.toLowerCase().includes(needle) || f.path.toLowerCase().includes(needle));
  // Folding only applies to the full list; a filter shows every match.
  const big = needle === '' ? shown.filter((f) => !isSmall(f)) : shown;
  const small = needle === '' ? shown.filter(isSmall) : [];
  const titles = new Map<string, number>();
  for (const f of flows) titles.set(f.title, (titles.get(f.title) ?? 0) + 1);
  const row = (f: FlowRow) => {
    const first = firstLine(f.first, f.title);
    return (
      <li key={f.story} className={`fp-item${f.reviewed ? ' reviewed' : ''}`}>
        <ReviewedMark reviewed={f.reviewed} title={f.title} onToggle={() => onToggleReviewed(f.key)} />
        <button className={`fp-row${current === f.story ? ' cur' : ''}`} onClick={() => onPick(f.story)}>
          <span className="fp-title">{f.title}</span>
          {f.path !== '' && (titles.get(f.title) ?? 0) > 1 && <span className="fp-path">{f.path}</span>}
          <span className="fp-meta">
            {plural(f.steps, 'step')} · {plural(f.lines, 'line')}
            {f.seen > 0 && <span className={f.seen === f.steps ? ' fp-done' : ''}> · {f.seen === f.steps ? 'seen' : `${f.seen} seen`}</span>}
          </span>
          {first !== '' && <span className="fp-first"><StoryText text={first} /></span>}
        </button>
      </li>
    );
  };
  // The "Also changed" tail stays after the other big flows.
  const ordered = [...big.filter((f) => f.story >= 0), ...big.filter((f) => f.story < 0)];
  return (
    <div className="flow-picker" role="dialog" aria-label="Pick a flow" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fp-card">
        <div className="fp-head">
          <h2>Which flow do you want to review?</h2>
          <button className="drawer-btn" aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" /></svg>
          </button>
        </div>
        <p className="fp-sub">Each flow starts where the code starts running and follows its calls. Pick one to step through it. <strong>{done} of {flows.length} reviewed.</strong></p>
        {flows.length > FILTER_AFTER && (
          <input className="fp-filter" type="search" placeholder="Filter by title or file" aria-label="Filter flows" value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) { e.preventDefault(); onPick(shown[0].story); } }} />
        )}
        <ul className="fp-list">
          {needle === '' && (
            <li className="fp-item fp-all">
              <span className="flow-check-gap" aria-hidden="true" />
              <button ref={first} className={`fp-row${current === null ? ' cur' : ''}`} onClick={() => onPick(null)}>
                <span className="fp-title">All flows, one after another</span>
                <span className="fp-meta">{plural(total, 'step')}</span>
              </button>
            </li>
          )}
          {ordered.map(row)}
          {small.length > 0 && (
            <li className="fp-small">
              <details>
                <summary>{small.length} small {small.length === 1 ? 'flow' : 'flows'}</summary>
                <ul className="fp-list">{small.map(row)}</ul>
              </details>
            </li>
          )}
          {shown.length === 0 && <li className="fp-none">No flow matches.</li>}
        </ul>
      </div>
    </div>
  );
}
