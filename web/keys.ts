/** Whether a global key shortcut applies: not while the user types in a field. */
export function shouldHandleKey(target: { tagName?: string; isContentEditable?: boolean } | null): boolean {
  if (target === null) return true;
  const t = target.tagName;
  return !(t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || target.isContentEditable === true);
}

/** What Esc does: close an open detail drawer, then an open rail drawer, then clear the keep set, then close the deepest open box. */
export function escAction(s: { detail: boolean; rail: boolean; keep: boolean; open: boolean }): 'drawer' | 'rail' | 'keep' | 'close' | null {
  return s.detail ? 'drawer' : s.rail ? 'rail' : s.keep ? 'keep' : s.open ? 'close' : null;
}

/** Cmd-K (Mac) or Ctrl-K: open the search box. Works while typing too. */
export function isSearchKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  return e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
}

/** The next highlighted row in a list of `n` after an arrow key, wrapping at both ends; -1 when the list is empty. */
export function moveSel(i: number, delta: 1 | -1, n: number): number {
  return n === 0 ? -1 : (i + delta + n) % n;
}
