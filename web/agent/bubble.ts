import type { SseEvent } from '../events.ts';
import type { AgentState } from '../api.ts';

/** The badge on the Agent rail button: what finished since the drawer was last open. */
export interface Bubble { count: number; warn: boolean; seenRun: number | null }
export const noBubble: Bubble = { count: 0, warn: false, seenRun: null };

/** Grows only when a run finishes (`last.id` is new); while the drawer is open it stays clear. */
export function bubbleOn(b: Bubble, ev: SseEvent, drawerOpen: boolean): Bubble {
  if (ev.event !== 'agent') return b;
  const last = (ev.data as AgentState | null)?.last ?? null;
  const seenRun = last?.id ?? b.seenRun;
  if (drawerOpen) return { count: 0, warn: false, seenRun };
  if (last === null || last.id === b.seenRun) return b;
  return { count: b.count + last.wrote, warn: b.warn || (!last.ok && !last.stopped), seenRun };
}

/** Opening the drawer clears the badge but remembers which run was seen. */
export const clearBubble = (b: Bubble): Bubble => ({ count: 0, warn: false, seenRun: b.seenRun });

export function badgeText(b: Bubble): string | null {
  if (b.warn) return '!';
  if (b.count <= 0) return null;
  return b.count > 99 ? '99+' : String(b.count);
}
