import { useEffect, useRef, useState } from 'react';
import { traceChoice, type Hop } from './trace-choice.ts';

export type { Hop };

interface SideProps {
  text: string;
  /** Said on the disabled button: why there is nowhere to go. */
  none: string;
  hops: Hop[] | null;
  more: number;
  onJump: (h: Hop) => void;
  onWhole: () => void;
}

/** One trace button. With several places to go it opens a list to pick from, plus the whole path. */
function Side({ text, none, hops, more, onJump, onWhole }: SideProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const choice = traceChoice(hops);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent): void => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', away); window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc, true); };
  }, [open]);
  const click = (): void => {
    if (choice === 'jump') onJump(hops![0]!);
    else if (choice === 'pick') setOpen((o) => !o);
  };
  return (
    <div className="trace-side" ref={ref}>
      <button disabled={choice === 'off'} title={choice === 'off' ? (hops === null ? 'Loading…' : none) : choice === 'jump' ? `Go to ${hops![0]!.label}` : undefined}
        aria-haspopup={choice === 'pick' ? 'menu' : undefined} aria-expanded={choice === 'pick' ? open : undefined} onClick={click}>
        {text}{choice === 'pick' ? ` (${hops!.length + more})` : ''}
      </button>
      {open && hops !== null && (
        <div className="trace-menu" role="menu">
          {hops.map((h) => <button key={h.id} role="menuitem" onClick={() => { setOpen(false); onJump(h); }}>{h.label}</button>)}
          {more > 0 && <div className="trace-more">and {more} more</div>}
          <button role="menuitem" className="trace-whole" onClick={() => { setOpen(false); onWhole(); }}>Light the whole path</button>
        </div>
      )}
    </div>
  );
}

export interface TraceRowProps {
  /** Code that uses this function (arrows point to it), and what it uses. Null while loading. */
  users: Hop[] | null; uses: Hop[] | null; moreUsers: number; moreUses: number;
  onJump: (h: Hop) => void;
  /** Light the whole path: 'users' follows the arrows, 'uses' goes against them. */
  onWhole: (towards: 'users' | 'uses') => void;
}

/** Backward (←) goes to what this function uses, forward (→) to the code that uses it, as the canvas arrows run. */
export function TraceRow({ users, uses, moreUsers, moreUses, onJump, onWhole }: TraceRowProps): React.JSX.Element {
  return (
    <div className="trace-row">
      <Side text="← Trace backward" none="This uses nothing in the stack" hops={uses} more={moreUses} onJump={onJump} onWhole={() => onWhole('uses')} />
      <Side text="Trace forward →" none="Nothing in the stack uses this" hops={users} more={moreUsers} onJump={onJump} onWhole={() => onWhole('users')} />
    </div>
  );
}
