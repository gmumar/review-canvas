import type { ReactNode } from 'react';
export type RailPanel = 'steps' | 'spec' | 'flows';

const ITEMS: { id: RailPanel; label: string; icon: ReactNode }[] = [
  { id: 'steps', label: 'Steps', icon: <><path d="M7 5h10M7 10h10M7 15h10" /><circle cx="3.5" cy="5" r="1" /><circle cx="3.5" cy="10" r="1" /><circle cx="3.5" cy="15" r="1" /></> },
  { id: 'spec', label: 'Spec', icon: <><path d="M5 2.5h7l3.5 3.5v11.5H5z" /><path d="M12 2.5V6h3.5M8 10h5M8 13.5h5" /></> },
  { id: 'flows', label: 'Flows and paths', icon: <><circle cx="4.5" cy="5" r="2" /><circle cx="15.5" cy="15" r="2" /><path d="M6.5 5H11a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h4.5" /></> },
];

/** A magnifying glass. */
const MAGNIFIER = <><circle cx="8.5" cy="8.5" r="5" /><path d="M12.2 12.2l4.8 4.8" /></>;

export function Rail({ open, onOpen, searching = false, onSearch }: { open: RailPanel | null; onOpen: (p: RailPanel | null) => void; searching?: boolean; onSearch?: () => void }) {
  return (
    <aside className="rail" aria-label="Panels">
      {onSearch !== undefined && (
        <button className="rail-btn" aria-label="Search" aria-pressed={searching} title="Search (⌘K)" onClick={onSearch}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{MAGNIFIER}</svg>
        </button>
      )}
      {ITEMS.map((it) => (
        <button key={it.id} className="rail-btn" aria-label={it.label} aria-pressed={open === it.id} title={it.label} onClick={() => onOpen(open === it.id ? null : it.id)}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">{it.icon}</svg>
        </button>
      ))}
    </aside>
  );
}
