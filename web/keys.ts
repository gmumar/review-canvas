/** Whether a global key shortcut applies: not while the user types in a field. */
export function shouldHandleKey(target: { tagName?: string; isContentEditable?: boolean } | null): boolean {
  if (target === null) return true;
  const t = target.tagName;
  return !(t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || target.isContentEditable === true);
}

/** What Esc closes: an open detail drawer, then an open rail drawer, then the screen goes up a level. */
export function escAction(s: { detail: boolean; rail: boolean; canGoUp: boolean }): 'drawer' | 'rail' | 'up' | null {
  return s.detail ? 'drawer' : s.rail ? 'rail' : s.canGoUp ? 'up' : null;
}
