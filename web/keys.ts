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
