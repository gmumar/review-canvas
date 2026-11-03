import type { LayersParam } from './api.ts';

/** `one:n` becomes `upto:n` when earlier PRs are included. */
export const effectiveLayers = (layer: LayersParam, earlier: boolean): LayersParam =>
  earlier && layer.startsWith('one:') ? `upto:${layer.slice(4)}` as LayersParam : layer;
