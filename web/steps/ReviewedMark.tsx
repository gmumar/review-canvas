/** A round toggle: an empty ring until reviewed, then a filled circle with a white checkmark. */
export function ReviewedMark({ reviewed, title, onToggle }: { reviewed: boolean; title: string; onToggle: () => void }) {
  return (
    <button className="flow-check" aria-pressed={reviewed}
      aria-label={reviewed ? `${title}: reviewed. Mark as not reviewed` : `Mark ${title} as reviewed`}
      title={reviewed ? 'Reviewed (click to undo)' : 'Mark flow as reviewed'}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}>
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        {reviewed
          ? <><circle cx="11" cy="11" r="10" fill="var(--done)" /><path d="M6.5 11.5 9.5 14.5 15.5 8" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></>
          : <circle cx="11" cy="11" r="9.25" fill="none" stroke="var(--edge)" strokeWidth="1.5" />}
      </svg>
    </button>
  );
}
