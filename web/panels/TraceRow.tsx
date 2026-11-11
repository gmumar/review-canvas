import { useEffect, useRef, useState } from 'react';
import { hopFile, hopFolder, hopsWhere, traceChoice, type Hop } from './trace-choice.ts';

export type { Hop };

interface SideProps {
  text: string;
  /** Said on the disabled button: why there is nowhere to go. */
  none: string;
  hops: Hop[] | null;
  onJump: (h: Hop) => void;
  onWhole: () => void;
  /** The list item under the pointer, so the canvas can light its arrow; null when it leaves. */
  onHover: (h: Hop | null) => void;
}

/** One trace button. With several places to go it opens a list to pick from, plus the whole path. */
function Side({ text, none, hops, onJump, onWhole, onHover }: SideProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const choice = traceChoice(hops);
  useEffect(() => {
    if (!open) { onHover(null); return; }
    const away = (e: MouseEvent): void => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', away); window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc, true); };
  }, [open]);
  const click = (): void => {
    if (choice === 'jump') onJump(hops![0]!);
    else if (choice === 'pick') setOpen((o) => !o);
  };
  // Under the button: where it leads (the function and its folder for one, the folders for several).
  const where = choice === 'jump' ? `${hops![0]!.label} ${hopsWhere(hops!) ?? ''}`.trim() : choice === 'pick' ? hopsWhere(hops!) : null;
  return (
    <div className="trace-side" ref={ref}>
      <button disabled={choice === 'off'} title={choice === 'off' ? (hops === null ? 'Loading…' : none) : choice === 'jump' ? `Go to ${hops![0]!.label}${hopFile(hops![0]!.id) !== null ? ` in ${hopFile(hops![0]!.id)}` : ''}` : undefined}
        aria-haspopup={choice === 'pick' ? 'menu' : undefined} aria-expanded={choice === 'pick' ? open : undefined} onClick={click}>
        <span className="trace-text">{text}{choice === 'pick' ? ` (${hops!.length})` : ''}</span>
        {where !== null && <span className="trace-where">{where}</span>}
      </button>
      {open && hops !== null && (
        <div className="trace-menu" role="menu">
          {hops.map((h) => {
            const folder = hopFolder(h.id);
            return (
              <button key={h.id} role="menuitem" title={hopFile(h.id) ?? undefined} onMouseEnter={() => onHover(h)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(h)} onBlur={() => onHover(null)} onClick={() => { setOpen(false); onJump(h); }}>
                <span className="trace-name">{h.label}</span>
                {folder !== null && <span className="trace-folder">{folder === '.' ? 'repo root' : `${folder}/`}</span>}
              </button>
            );
          })}
          <button role="menuitem" className="trace-whole" onClick={() => { setOpen(false); onWhole(); }}>Light the whole path</button>
        </div>
      )}
    </div>
  );
}

export interface TraceRowProps {
  /** Code that uses this function (arrows point to it), and what it uses. Null while loading. */
  users: Hop[] | null; uses: Hop[] | null;
  onJump: (h: Hop) => void;
  /** A list item under the pointer (null when it leaves), to light its arrow on the canvas. */
  onHoverHop: (h: Hop | null) => void;
  /** Light the whole path: 'users' follows the arrows, 'uses' goes against them. */
  onWhole: (towards: 'users' | 'uses') => void;
}

/** Backward (←) goes to what this function uses, forward (→) to the code that uses it, as the canvas arrows run. */
export function TraceRow({ users, uses, onJump, onHoverHop, onWhole }: TraceRowProps): React.JSX.Element {
  return (
    <div className="trace-row">
      <Side text="← Trace backward" none="This uses nothing in the stack" hops={uses} onJump={onJump} onHover={onHoverHop} onWhole={() => onWhole('uses')} />
      <Side text="Trace forward →" none="Nothing in the stack uses this" hops={users} onJump={onJump} onHover={onHoverHop} onWhole={() => onWhole('users')} />
    </div>
  );
}
