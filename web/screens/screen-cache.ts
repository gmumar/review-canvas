import type { Screen } from '../api.ts';
import type { CardsLayout } from './cards-layout.ts';

export interface CachedScreen { screen: Screen; layout: CardsLayout | null }
export interface ScreenCache {
  get(key: string): CachedScreen | undefined;
  set(key: string, value: CachedScreen): void;
  clear(): void;
}

export const screenKey = (at: string, layers: string, page: number): string => `${at}|${layers}|${page}`;

/** A small LRU of fetched screens with their layouts. A `get` counts as a use. */
export function createScreenCache(max = 30): ScreenCache {
  const map = new Map<string, CachedScreen>();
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
      while (map.size > max) map.delete(map.keys().next().value as string);
    },
    clear() { map.clear(); },
  };
}
