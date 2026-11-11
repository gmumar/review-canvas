import { useEffect, useRef } from 'react';
import { StoryText } from '../shell/RailDrawer.tsx';
import type { FlowRow } from './flows.ts';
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

/** Pick one flow to step through, or walk them all in order. */
export function FlowPicker({ flows, current, onPick, onToggleReviewed, onClose }: FlowPickerProps) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const total = flows.reduce((n, f) => n + f.steps, 0);
  const done = flows.filter((f) => f.reviewed).length;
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
        <ul className="fp-list">
          {flows.map((f, i) => (
            <li key={f.story} className={`fp-item${f.reviewed ? ' reviewed' : ''}`}>
              <ReviewedMark reviewed={f.reviewed} title={f.title} onToggle={() => onToggleReviewed(f.key)} />
              <button ref={i === 0 ? first : undefined} className={`fp-row${current === f.story ? ' cur' : ''}`} onClick={() => onPick(f.story)}>
                <span className="fp-title">{f.title}</span>
                <span className="fp-meta">
                  {plural(f.steps, 'step')} · {plural(f.lines, 'line')}
                  {f.seen > 0 && <span className={f.seen === f.steps ? ' fp-done' : ''}> · {f.seen === f.steps ? 'seen' : `${f.seen} seen`}</span>}
                </span>
                {f.first !== '' && <span className="fp-first"><StoryText text={f.first} /></span>}
              </button>
            </li>
          ))}
          <li className="fp-item fp-all">
            <span className="flow-check-gap" aria-hidden="true" />
            <button className={`fp-row${current === null ? ' cur' : ''}`} onClick={() => onPick(null)}>
              <span className="fp-title">All flows, one after another</span>
              <span className="fp-meta">{plural(total, 'step')}</span>
            </button>
          </li>
        </ul>
      </div>
    </div>
  );
}
