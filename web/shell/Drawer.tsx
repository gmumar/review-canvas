import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { clampWidth as clamp, DEFAULT_WIDTH as DEFAULT, MAX_WIDTH as MAX, MIN_WIDTH as MIN } from './drawer-width.ts';

const STORE = 'rc-drawer-width';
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
  /** Back and forward through what the drawer showed before. */
  nav?: { onBack: () => void; onForward: () => void; canBack: boolean; canForward: boolean };
  children: ReactNode;
}

/** The detail drawer: a right overlay over the main panel, resizable by its left edge, with a full-screen toggle. */
export function Drawer({ tag, title, onClose, nav, children }: DrawerProps) {
  const [width, setWidth] = useState(readWidth);
  const [full, setFull] = useState(false);
  const latest = useRef(width);
  latest.current = width;

  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []); // a drag cut short by closing must not leak its listeners
  const startDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    stopDrag.current?.();
    const startX = e.clientX;
    const startW = latest.current;
    const onMove = (m: PointerEvent): void => { const w = clamp(startW + (startX - m.clientX)); latest.current = w; setWidth(w); };
    const end = (): void => {
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp);
      stopDrag.current = null;
    };
    const onUp = (): void => { end(); writeWidth(latest.current); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    stopDrag.current = end;
  }, []);
  const nudge = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); e.stopPropagation();
    const w = clamp(width + (e.key === 'ArrowLeft' ? 24 : -24));
    setWidth(w); writeWidth(w);
  };

  return (
    <aside className={`drawer${full ? ' full' : ''}`} aria-label="Detail" style={full ? undefined : { width }}>
      {!full && <div className="drawer-grip" role="separator" aria-orientation="vertical" aria-label="Resize drawer" aria-valuemin={MIN} aria-valuemax={MAX} aria-valuenow={width} tabIndex={0} onPointerDown={startDrag} onKeyDown={nudge} />}
      <div className="drawer-head">
        {nav !== undefined && (
          <span className="drawer-nav">
            <button className="drawer-btn" aria-label="Back to the previous file" title="Back" disabled={!nav.canBack} onClick={nav.onBack}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8.5 3 4.5 7l4 4" /></svg>
            </button>
            <button className="drawer-btn" aria-label="Forward to the next file" title="Forward" disabled={!nav.canForward} onClick={nav.onForward}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5.5 3 9.5 7l-4 4" /></svg>
            </button>
          </span>
        )}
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
