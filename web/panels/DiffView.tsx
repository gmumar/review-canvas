import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { getDiff, type SymbolDiff } from '../api.ts';
import { callName, highlightLine, languageFor, linkCalls } from './highlight.ts';
import { hopFile, type Hop } from './trace-choice.ts';

/** Keeps the lines whose head line is in range; a deleted line stays when the next head line is in range. */
function inRange(lines: SymbolDiff['lines'], r: { startLine: number; endLine: number }): SymbolDiff['lines'] {
  const ok = (n: number | null | undefined): boolean => n != null && n >= r.startLine && n <= r.endLine;
  return lines.filter((l, i) => {
    if (l.head != null) return ok(l.head);
    const next = lines.slice(i + 1).find((x) => x.head != null);
    return ok(next?.head);
  });
}

export interface DiffViewProps {
  id: string;
  range?: { startLine: number; endLine: number };
  /** Functions this one calls: their names in the code become links. */
  links?: Hop[];
  onJump?: (h: Hop) => void;
  /** The link under the pointer (or keyboard focus), so the canvas can light its arrow; null when none. */
  onHoverHop?: (h: Hop | null) => void;
}

/**
 * Unified line diff of one symbol. Only highlight.js output (built from escaped source) is rendered as HTML.
 * A call to a function in `links` is a link: hovering shows where it goes, clicking goes there.
 */
export function DiffView({ id, range, links = [], onJump, onHoverHop }: DiffViewProps) {
  const [diff, setDiff] = useState<SymbolDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showFormat, setShowFormat] = useState(false);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  // Name in code → index in `links`. A name shared by two functions is ambiguous, so it links to neither.
  const names = useMemo(() => {
    if (onJump === undefined) return new Map<string, number>();
    const m = new Map<string, number>(); const dup = new Set<string>();
    links.forEach((h, i) => { const n = callName(h.id); if (n === null) return; if (m.has(n)) dup.add(n); else m.set(n, i); });
    for (const n of dup) m.delete(n);
    return m;
  }, [links, onJump]);
  const hopAt = (t: EventTarget | null): Hop | undefined => {
    const el = (t as HTMLElement | null)?.closest?.('.code-link') as HTMLElement | null | undefined;
    return el == null ? undefined : links[Number(el.dataset.hop)];
  };
  const go = (t: EventTarget | null): boolean => { const h = hopAt(t); if (h === undefined || onJump === undefined) return false; leave(); onJump(h); return true; };
  const leave = (): void => { setTip(null); onHoverHop?.(null); };
  const hover = (t: EventTarget | null): void => {
    const h = hopAt(t);
    if (h === undefined) { leave(); return; }
    onHoverHop?.(h);
    const r = (t as HTMLElement).closest('.code-link')!.getBoundingClientRect();
    const file = hopFile(h.id);
    setTip({ text: `Go to ${h.label}${file !== null ? ` · ${file}` : ''}`, x: r.left, y: r.bottom + 4 });
  };

  useEffect(() => {
    let live = true;
    setDiff(null); setError(null); setShowFormat(false);
    getDiff(id).then((d) => { if (live) setDiff(d); }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [id]);

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (diff === null) return <div className="placeholder">Loading diff…</div>;
  if (diff.formatOnly && !showFormat) {
    return <button className="rc-link" onClick={() => setShowFormat(true)}>format-only change — show</button>;
  }
  const lang = languageFor(diff.path);
  return (
    <div className="rc-diff" role="table" aria-label={`Diff of ${diff.path}`}
      onClick={(e) => { go(e.target); }} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && go(e.target)) e.preventDefault(); }}
      onMouseOver={(e) => hover(e.target)} onMouseLeave={leave} onFocus={(e) => hover(e.target)} onBlur={leave}>
      {(range ? inRange(diff.lines, range) : diff.lines).map((l, i) => (l.kind === 'gap' ? <div key={i} className="rc-dl rc-gap" role="row" aria-label="lines skipped">⋯</div> : (
        <div key={i} className={`rc-dl rc-${l.kind}`} role="row">
          <span className="rc-ln">{l.base ?? ''}</span>
          <span className="rc-ln">{l.head ?? ''}</span>
          <span className="rc-sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}</span>
          <code dangerouslySetInnerHTML={{ __html: linkCalls(highlightLine(l.text, lang), names) }} />
        </div>
      )))}
      {tip !== null && createPortal(<div className="code-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>, document.body)}
    </div>
  );
}
