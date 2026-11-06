import type { BoxKind } from './box-kind.ts';

const PATHS: Record<BoxKind, string> = {
  folder: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.5 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z',
  group: 'M5.5 2.5h4.5l2.5 2.5v6.5H5.5z M10 2.5V5h2.5 M3.5 5v8.5h6.5',
  file: 'M4 1.5h5l3.5 3.5v9.5h-8.5z M9 1.5V5h3.5 M6 8.5h4 M6 11h4',
  function: 'M6 2.5c-1.5 0-2 .8-2 2v1.5c0 1-.6 2-1.5 2 .9 0 1.5 1 1.5 2v1.5c0 1.2.5 2 2 2 M10 2.5c1.5 0 2 .8 2 2v1.5c0 1 .6 2 1.5 2-.9 0-1.5 1-1.5 2v1.5c0 1.2-.5 2-2 2',
  class: 'M8 1.8l5.5 3.1v6.2L8 14.2l-5.5-3.1V4.9z M2.5 4.9L8 8l5.5-3.1 M8 8v6.2',
  type: 'M8 2l6 6-6 6-6-6z',
  value: 'M5.5 2.5l-1 11 M11.5 2.5l-1 11 M2.5 6h11 M2 10.5h11',
  more: 'M3.5 8h.01 M8 8h.01 M12.5 8h.01',
};

/** A small line icon for what a box is. */
export function KindIcon({ kind }: { kind: BoxKind }): React.JSX.Element {
  return (
    <svg className={`bx-icon k-${kind}`} viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={kind === 'more' ? 2.6 : 1.4} strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[kind]} />
    </svg>
  );
}
