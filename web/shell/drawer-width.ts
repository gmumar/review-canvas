export const MIN_WIDTH = 320;
export const MAX_WIDTH = 900;
export const DEFAULT_WIDTH = 420;

export const clampWidth = (w: number): number => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(w)));
