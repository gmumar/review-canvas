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
  it('places highlighted functions first, centred on their row, at full name width', () => {
    const fn = t('normalize_sector', 14, 30, 4, { fn: 'at', boxW: 60, boxH: 10 });
    const out = placeTags([t('registry', 10, 20, 1), fn], 1000, 600);
    expect(out.map((o) => o.id)).toEqual(['normalize_sector']);
    expect(out[0]!.y).toBe(30 + 5 - 11);
    expect(out[0]!.w).toBeGreaterThan(60);
  });
  it('places files before folders', () => {
    const out = placeTags([t('dir', 12, 22, 1), t('a.py', 10, 20, 5, { file: true })], 1000, 600);
    expect(out.map((o) => o.id)).toEqual(['a.py']);
  });
});
