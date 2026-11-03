import type { Screen } from '../api.ts';
import type { CardsLayout } from './cards-layout.ts';

export interface CachedScreen { screen: Screen; layout: CardsLayout | null }
export interface ScreenCache {
  get(key: string): CachedScreen | undefined;
  set(key: string, value: CachedScreen): void;
  clear(): void;
  /** Entries stay readable (they render at once) but `isStale` is true for them until they are set again. */
  markStale(): void;
  /** True for a missing entry and for one set before the last `markStale`. */
  isStale(key: string): boolean;
}

/** The screens differ by layer view and by reading order (step numbers on them follow it). */
export const screenKey = (at: string, layers: string, page: number, order = 'steps', scope = 'changes'): string =>
  `${at}|${layers}|${page}${order === 'steps' ? '' : `|${order}`}${scope === 'changes' ? '' : '|all'}`;

/** A small LRU of fetched screens with their layouts. A `get` counts as a use. */
export function createScreenCache(max = 30): ScreenCache {
  const map = new Map<string, CachedScreen>();
  const born = new Map<string, number>(); // the epoch each entry was set in
  let epoch = 0;
  return {
    get(key) {
      const v = map.get(key);
      if (v === undefined) return undefined;
      map.delete(key);
      map.set(key, v);
      return v;
    },
    set(key, value) {
      map.delete(key);
      map.set(key, value);
      born.set(key, epoch);
      while (map.size > max) { const old = map.keys().next().value as string; map.delete(old); born.delete(old); }
    },
    clear() { map.clear(); born.clear(); },
    markStale() { epoch++; },
    isStale(key) { const b = born.get(key); return b === undefined || b < epoch; },
  };
}
