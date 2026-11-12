/** Below this zoom a folder's own name is too small to read, so a name tag is drawn over it at a fixed size. */
export const FOLDER_TAG_ZOOM = 0.75;
/** Function rows use smaller text, so a highlighted function gets its tag sooner. */
export const FN_TAG_ZOOM = 0.9;
const FN_TAG_MAX_W = 280;
const TAG_H = 22;
const tagWidth = (text: string): number => text.length * 7.2 + 20; // 12 px Atkinson Hyperlegible Next, plus padding

export interface TagBox { id: string; text: string; x: number; y: number; w: number; depth: number; boxW: number; boxH: number; changed: boolean; fn?: 'kept' | 'at'; file?: boolean; hid?: boolean }

/**
 * Name tags for folders at the top left of their boxes, in view pixels. Outer folders go first; a tag that would
 * cover one already placed is left out (zoom in to see it). Boxes out of the `w`×`h` view get none.
 * Highlighted functions (`fn`) go before every folder, sit centred on their row and keep their full name.
 * Files (only open ones are passed in) go before folders.
 */
export function placeTags(boxes: TagBox[], w: number, h: number): TagBox[] {
  const out: TagBox[] = [];
  const rank = (b: TagBox): number => (b.fn === 'at' ? 0 : b.fn === 'kept' ? 1 : b.file === true ? 2 : 3);
  for (const b of [...boxes].sort((p, q) => rank(p) - rank(q) || p.depth - q.depth || p.y - q.y || p.x - q.x)) {
    if (b.x > w || b.y > h || b.x + b.boxW < 0 || b.y + b.boxH < 0) continue;
    // A box cut off at the top or left keeps its tag in view, as long as the box is.
    const x = Math.max(b.x, 4);
    const y = Math.max(b.fn !== undefined ? b.y + b.boxH / 2 - TAG_H / 2 : b.y, 4);
    const tw = b.fn !== undefined ? Math.min(tagWidth(b.text), FN_TAG_MAX_W) : Math.min(tagWidth(b.text), Math.max(b.boxW - (x - b.x), 90));
    if (out.some((o) => x < o.x + o.w + 4 && o.x < x + tw + 4 && y < o.y + TAG_H + 2 && o.y < y + TAG_H + 2)) continue;
    out.push({ ...b, x, y, w: tw });
  }
  return out;
}
