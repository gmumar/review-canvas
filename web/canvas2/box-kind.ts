/** How a box looks: what it is, beyond being a box. */
export type BoxKind = 'folder' | 'group' | 'file' | 'function' | 'class' | 'type' | 'value' | 'more';

/** The look for a tree node. A symbol's kind is the last `:kind` of its id (`sym:path#name:function~2`). */
export function boxKind(n: { kind: string; id: string }): BoxKind {
  // The root area ("root files") is the loose files at the top, not a real folder.
  if (n.id === 'area:.') return 'group';
  switch (n.kind) {
    case 'dir': case 'area': case 'root': return 'folder';
    case 'files': return 'group';
    case 'file': return 'file';
    case 'more': return 'more';
    default: break;
  }
  if (n.id.startsWith('rest:imports:')) return 'type';
  const k = /:([a-z]+)(?:~\d+)?$/.exec(n.id)?.[1];
  if (k === 'function' || k === 'method') return 'function';
  if (k === 'class') return 'class';
  if (k === 'interface' || k === 'type') return 'type';
  return 'value';
}

/** Spoken names, for titles and the legend. */
export const KIND_NAME: Record<BoxKind, string> = {
  folder: 'folder', group: 'files', file: 'file', function: 'function', class: 'class', type: 'type', value: 'constant', more: 'more',
};
