import { useCallback, useRef, useState, type ReactNode } from 'react';

const MIN = 320;
const MAX = 900;
const DEFAULT = 420;
const STORE = 'rc-drawer-width';

const clamp = (w: number): number => Math.min(MAX, Math.max(MIN, Math.round(w)));
function readWidth(): number {
  try { const n = Number(localStorage.getItem(STORE)); return Number.isFinite(n) && n > 0 ? clamp(n) : DEFAULT; } catch { return DEFAULT; }
}
function writeWidth(w: number): void {
  try { localStorage.setItem(STORE, String(w)); } catch { /* storage unavailable: the width lasts for this session only */ }
}

export interface DrawerProps {
  /** Short label before the title, such as a part number. */
  tag?: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** The detail drawer: a right overlay over the main panel, resizable by its left edge, with a full-screen toggle. */
export function Drawer({ tag, title, onClose, children }: DrawerProps) {
  const [width, setWidth] = useState(readWidth);
  const [full, setFull] = useState(false);
  const latest = useRef(width);
  latest.current = width;

  const startDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = latest.current;
    const onMove = (m: PointerEvent): void => { const w = clamp(startW + (startX - m.clientX)); latest.current = w; setWidth(w); };
    const onUp = (): void => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); writeWidth(latest.current); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);
  const nudge = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const w = clamp(width + (e.key === 'ArrowLeft' ? 24 : -24));
    setWidth(w); writeWidth(w);
  };

  return (
    <aside className={`drawer${full ? ' full' : ''}`} aria-label="Detail" style={full ? undefined : { width }}>
      {!full && <div className="drawer-grip" role="separator" aria-orientation="vertical" aria-label="Resize drawer" aria-valuemin={MIN} aria-valuemax={MAX} aria-valuenow={width} tabIndex={0} onPointerDown={startDrag} onKeyDown={nudge} />}
      <div className="drawer-head">
        {tag !== undefined && tag !== '' && <span className="drawer-tag">{tag}</span>}
        <span className="drawer-title">{title}</span>
        <button className="drawer-btn" aria-label={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full} onClick={() => setFull(!full)}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M2 5V2h3M9 2h3v3M12 9v3H9M5 12H2V9" /></svg>
        </button>
        <button className="drawer-btn" aria-label="Close" onClick={onClose}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" /></svg>
        </button>
      </div>
      <div className="drawer-body">{children}</div>
    </aside>
  );
}
