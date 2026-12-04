import { useEffect, useRef, useState } from 'react';
import { postCompare } from '../api.ts';
import { baseOptions, baseValid, defaultBase, headGroups, headKey, headOf, startChoice, type CompareDto } from './compare.ts';

export interface CompareDialogProps {
  compare: CompareDto;
  onClose: () => void;
}

/** Pick what to compare: a base and the changes on top of it. */
export function CompareDialog({ compare, onClose }: CompareDialogProps) {
  const [choice, setChoice] = useState(() => startChoice(compare));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  useEffect(() => {
    const on = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  const pickHead = (key: string): void => {
    const head = headOf(key);
    // A PR starts from its own base; otherwise keep the base while it is still offered.
    const base = head.kind === 'pr' || !baseValid(compare, head, choice.base) ? defaultBase(compare, head) : choice.base;
    setChoice({ head, base });
  };
  const go = (): void => {
    setBusy(true); setError(null);
    postCompare(choice.base, choice.head).then(() => { /* the page reloads on the `compare` done event */ }, (e: unknown) => { setError(e instanceof Error ? e.message : String(e)); setBusy(false); });
  };
  const ready = choice.base !== '' && !(choice.head.kind === 'branch' && choice.head.name === choice.base);
  return (
    <div className="flow-picker" role="dialog" aria-label="Change what to compare" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fp-card">
        <div className="fp-head">
          <h2>What do you want to review?</h2>
          <button className="drawer-btn" aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" /></svg>
          </button>
        </div>
        <p className="fp-sub">Pick the changes to read, and what to compare them with.</p>
        <div className="cmp-fields">
          <label className="cmp-field"><span>Changes</span>
            <select ref={first} value={headKey(choice.head)} disabled={busy} onChange={(e) => pickHead(e.target.value)}>
              {headGroups(compare).map((g, i) => g.label === null
                ? g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)
                : <optgroup key={i} label={g.label}>{g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>)}
            </select>
          </label>
          <label className="cmp-field"><span>Base</span>
            <select value={choice.base} disabled={busy} onChange={(e) => setChoice({ ...choice, base: e.target.value })}>
              {baseOptions(compare, choice.head).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        </div>
        {error !== null && <p className="cmp-error" role="alert">{error}</p>}
        <div className="cmp-actions">
          {busy && <span className="cmp-busy" role="status">Reading the code…</span>}
          <button className="start" onClick={go} disabled={busy || !ready}>Compare</button>
        </div>
      </div>
    </div>
  );
}
