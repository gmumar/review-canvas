import { describe, expect, it } from 'vitest';
import { placeTags, type TagBox } from '../../web/canvas2/folder-tags.ts';

const t = (id: string, x: number, y: number, depth: number, o: Partial<TagBox> = {}): TagBox =>
  ({ id, text: id, x, y, w: 0, depth, boxW: 200, boxH: 100, changed: false, ...o });

describe('placeTags', () => {
  it('tags each folder in view at its top left', () => {
    const out = placeTags([t('src', 10, 20, 1), t('lib', 400, 20, 1)], 1000, 600);
    expect(out.map((o) => [o.id, o.x, o.y])).toEqual([['src', 10, 20], ['lib', 400, 20]]);
  });
  it('drops a nested folder whose tag would cover its parent\'s', () => {
    const out = placeTags([t('src/view', 14, 26, 2), t('src', 10, 20, 1)], 1000, 600);
    expect(out.map((o) => o.id)).toEqual(['src']);
  });
  it('skips boxes out of view and keeps a cut-off box\'s tag on screen', () => {
    const out = placeTags([t('gone', 2000, 20, 1), t('left', -50, -30, 1)], 1000, 600);
    expect(out.map((o) => [o.id, o.x, o.y])).toEqual([['left', 4, 4]]);
  });
});
