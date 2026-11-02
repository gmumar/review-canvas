import { useEffect, useState } from 'react';
import { getDiff, type SymbolDiff } from '../api.ts';
import { highlightLine, languageFor } from './highlight.ts';

/** Unified line diff of one symbol. Only highlight.js output (built from escaped source) is rendered as HTML. */
export function DiffView({ id }: { id: string }) {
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
      {diff.lines.map((l, i) => (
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
