import { useEffect, useRef, useState } from 'react';
import { getSearch, type SearchHit } from '../api.ts';
import { moveSel } from '../keys.ts';

const DEBOUNCE_MS = 120;

export interface SearchBoxProps {
  onPick: (hit: SearchHit) => void;
  onClose: () => void;
}

/** Cmd-K: type a function, class or file name, pick with ↑ ↓ and Enter. */
export function SearchBox({ onPick, onClose }: SearchBoxProps) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [sel, setSel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (q.trim() === '') { setHits([]); setError(null); return; }
    let alive = true;
    const t = setTimeout(() => {
      getSearch(q).then((r) => { if (alive) { setHits(r.hits); setSel(0); setError(null); } }, (e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    }, DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);
  useEffect(() => { list.current?.children[sel]?.scrollIntoView({ block: 'nearest' }); }, [sel]);

  const key = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => moveSel(i, e.key === 'ArrowDown' ? 1 : -1, hits.length)); }
    else if (e.key === 'Enter') { e.preventDefault(); const h = hits[sel]; if (h) onPick(h); }
  };
  const folder = (p: string): string => { const i = p.lastIndexOf('/'); return i < 0 ? 'repo root' : `${p.slice(0, i)}/`; };
  return (
    <div className="flow-picker search-box" role="dialog" aria-label="Search" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fp-card">
        <input ref={input} className="sb-input" aria-label="Search functions and files" placeholder="Jump to a function, class or file…" value={q}
          onChange={(e) => setQ(e.target.value)} onKeyDown={key} role="combobox" aria-expanded={hits.length > 0} aria-controls="sb-list"
          aria-activedescendant={hits[sel] ? `sb-${sel}` : undefined} />
        {error !== null && <div className="error" role="alert">{error}</div>}
        {q.trim() !== '' && hits.length === 0 && error === null && <p className="fp-sub sb-empty">No matches</p>}
        {hits.length > 0 && (
          <ul className="fp-list sb-list" id="sb-list" role="listbox" ref={list}>
            {hits.map((h, i) => (
              <li key={h.id} id={`sb-${i}`} role="option" aria-selected={i === sel}>
                <button className={`fp-row${i === sel ? ' cur' : ''}`} tabIndex={-1} onMouseMove={() => setSel(i)} onClick={() => onPick(h)}>
                  <span className="fp-title">{h.changed && <i className="lg-dot" title="changed" />}{h.name}</span>
                  <span className="fp-meta">{h.kind}</span>
                  <span className="fp-first">{h.kind === 'file' ? folder(h.path) : `${h.path}${h.line ? `:${h.line}` : ''}`}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="fp-sub sb-hint">↑ ↓ to move · Enter to open · Esc to close</p>
      </div>
    </div>
  );
}
