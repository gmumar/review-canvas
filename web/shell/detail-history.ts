/** What the detail drawer showed: a file or function, by id, with its title. */
export interface DetailEntry { id: string; title: string }
/** The drawer's back/forward trail, like a browser's: `at` is the entry shown now (-1 when empty). */
export interface DetailHistory { items: DetailEntry[]; at: number }

const MAX = 50;
export const emptyHistory: DetailHistory = { items: [], at: -1 };

/** Opening an entry: forward entries go, it becomes the newest; the same entry again adds nothing. */
export function visit(h: DetailHistory, e: DetailEntry): DetailHistory {
  if (h.items[h.at]?.id === e.id) return h;
  const items = [...h.items.slice(0, h.at + 1), e].slice(-MAX);
  return { items, at: items.length - 1 };
}
export const canBack = (h: DetailHistory): boolean => h.at > 0;
export const canForward = (h: DetailHistory): boolean => h.at < h.items.length - 1;
export const back = (h: DetailHistory): DetailHistory => (canBack(h) ? { ...h, at: h.at - 1 } : h);
export const forward = (h: DetailHistory): DetailHistory => (canForward(h) ? { ...h, at: h.at + 1 } : h);
