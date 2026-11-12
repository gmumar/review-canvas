import { useEffect, useRef, useState } from 'react';

/** "N hidden" in the top bar: a list of hidden canvas boxes, each with Show, and Show all. Nothing when none are hidden. */
export function HiddenChip({ hidden, onShow, onShowAll }: { hidden: Record<string, string>; onShow: (id: string) => void; onShowAll: () => void }) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const ids = Object.keys(hidden);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent): void => { if (host.current && !host.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  useEffect(() => { if (ids.length === 0) setOpen(false); }, [ids.length]);
  if (ids.length === 0) return null;
  return (
    <div className="hc" ref={host}>
      <button className="hc-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <EyeOff /> {ids.length} hidden
      </button>
      {open && (
        <div className="hc-pop" role="dialog" aria-label="Hidden cards">
          <ul>
            {ids.map((id) => (
              <li key={id}>
                <span className="hc-label" title={id}>{hidden[id]}</span>
                <button className="hc-show" onClick={() => onShow(id)}>Show</button>
              </li>
            ))}
          </ul>
          <button className="hc-all" onClick={onShowAll}>Show all</button>
        </div>
      )}
    </div>
  );
}

/** An eye with a slash: "hidden". */
export function EyeOff({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
      <path d="M2.5 13.5l11-11" />
    </svg>
  );
}
