/** A function next to this one: the code that uses it, or what it uses. */
export interface Hop { id: string; label: string }

/** What a trace button does: nothing to go to, go straight there, or let the reviewer pick. */
export function traceChoice(hops: Hop[] | null): 'off' | 'jump' | 'pick' {
  return hops === null || hops.length === 0 ? 'off' : hops.length === 1 ? 'jump' : 'pick';
}

/** The file a node id lives in (`sym:src/a/b.ts#f:function` → `src/a/b.ts`), or null when the id names no file. */
export function hopFile(id: string): string | null {
  const m = /^(?:sym|file):([^#]+)/.exec(id);
  return m === null ? null : m[1]!;
}

/** The folder a node id lives in (`src/a`), '.' for files at the top of the repo, or null when unknown. */
export function hopFolder(id: string): string | null {
  const f = hopFile(id);
  if (f === null) return null;
  const i = f.lastIndexOf('/');
  return i < 0 ? '.' : f.slice(0, i);
}

/** What a trace button says about where it goes: the one folder all hops are in, or how many folders. */
export function hopsWhere(hops: Hop[]): string | null {
  const folders = [...new Set(hops.map((h) => hopFolder(h.id)).filter((f): f is string => f !== null))];
  if (folders.length === 0) return null;
  return folders.length === 1 ? `in ${folders[0] === '.' ? 'the repo root' : `${folders[0]}/`}` : `in ${folders.length} folders`;
}
