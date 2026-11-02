import { useEffect, useState } from 'react';
import { getDiff, type SymbolDiff } from '../api.ts';
import { highlightLine, languageFor } from './highlight.ts';

/** Unified line diff of one symbol. Only highlight.js output (built from escaped source) is rendered as HTML. */
/** Keeps the lines whose head line is in range; a deleted line stays when the next head line is in range. */
function inRange(lines: SymbolDiff['lines'], r: { startLine: number; endLine: number }): SymbolDiff['lines'] {
  const ok = (n: number | null | undefined): boolean => n != null && n >= r.startLine && n <= r.endLine;
  return lines.filter((l, i) => {
    if (l.head != null) return ok(l.head);
    const next = lines.slice(i + 1).find((x) => x.head != null);
    return ok(next?.head);
  });
}

export function DiffView({ id, range }: { id: string; range?: { startLine: number; endLine: number } }) {
  const [diff, setDiff] = useState<SymbolDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showFormat, setShowFormat] = useState(false);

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
    <div className="rc-diff" role="table" aria-label={`Diff of ${diff.path}`}>
      {(range ? inRange(diff.lines, range) : diff.lines).map((l, i) => (
        <div key={i} className={`rc-dl rc-${l.kind}`} role="row">
          <span className="rc-ln">{l.base ?? ''}</span>
          <span className="rc-ln">{l.head ?? ''}</span>
          <span className="rc-sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}</span>
          <code dangerouslySetInnerHTML={{ __html: highlightLine(l.text, lang) }} />
        </div>
      ))}
    </div>
  );
}
