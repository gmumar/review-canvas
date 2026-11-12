import type { ReactNode } from 'react';
import { badgeText, type Bubble } from '../agent/bubble.ts';
export type RailPanel = 'steps' | 'spec' | 'flows' | 'agent';

const ITEMS: { id: RailPanel; label: string; icon: ReactNode }[] = [
  { id: 'steps', label: 'Steps', icon: <><path d="M7 5h10M7 10h10M7 15h10" /><circle cx="3.5" cy="5" r="1" /><circle cx="3.5" cy="10" r="1" /><circle cx="3.5" cy="15" r="1" /></> },
  { id: 'spec', label: 'Spec', icon: <><path d="M5 2.5h7l3.5 3.5v11.5H5z" /><path d="M12 2.5V6h3.5M8 10h5M8 13.5h5" /></> },
  { id: 'flows', label: 'Flows and paths', icon: <><circle cx="4.5" cy="5" r="2" /><circle cx="15.5" cy="15" r="2" /><path d="M6.5 5H11a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h4.5" /></> },
  { id: 'agent', label: 'Agent', icon: <><path d="M9 2.5l1.6 4.9 4.9 1.6-4.9 1.6L9 15.5l-1.6-4.9L2.5 9l4.9-1.6z" /><path d="M15.5 12.5v4M13.5 14.5h4" /></> },
];

/** A magnifying glass. */
const MAGNIFIER = <><circle cx="8.5" cy="8.5" r="5" /><path d="M12.2 12.2l4.8 4.8" /></>;

export function Rail({ open, onOpen, searching = false, onSearch, badges = {}, busy = {} }: { badges?: Partial<Record<RailPanel, Bubble>>; busy?: Partial<Record<RailPanel, boolean>>; open: RailPanel | null; onOpen: (p: RailPanel | null) => void; searching?: boolean; onSearch?: () => void }) {
  return (
    <aside className="rail" aria-label="Panels">
      {onSearch !== undefined && (
        <button className="rail-btn" aria-label="Search" aria-pressed={searching} title="Search (⌘K)" onClick={onSearch}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{MAGNIFIER}</svg>
        </button>
      )}
      {ITEMS.map((it) => {
        const b = badges[it.id];
        const text = b ? badgeText(b) : null;
        const working = busy[it.id] === true;
        const label = [it.label, working ? 'working' : null, text === null ? null : text === '!' ? 'last run failed' : `${text} new`].filter((x) => x !== null).join(', ');
        return (
          <button key={it.id} className="rail-btn" aria-label={label} aria-pressed={open === it.id} title={it.label} onClick={() => onOpen(open === it.id ? null : it.id)}>
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">{it.icon}</svg>
            {working && <span className="rail-spin" aria-hidden="true" />}
            {text !== null && <span className="rail-badge" aria-hidden="true">{text}</span>}
          </button>
        );
      })}
    </aside>
  );
}
