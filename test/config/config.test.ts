import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchGlob } from '../../src/config/glob.ts';
import { DEFAULT_CONFIG, loadConfig, loadReviewConfig } from '../../src/config/config.ts';
import { makeRepo } from '../helpers/repo.ts';

describe('matchGlob', () => {
  const rows: [string, string, boolean][] = [
    ['a/b/c.lock', '**/*.lock', true],
    ['c.lock', '**/*.lock', true],
    ['a/vendor/x/y.go', '**/vendor/**', true],
    ['src/a.ts', 'src/*.ts', true],
    ['src/x/a.ts', 'src/*.ts', false],
    ['a.test.ts', '**/*.test.*', true],
    ['ab', 'a?', true],
  ];
  it.each(rows)('matchGlob(%s, %s) === %s', (path, glob, expected) => {
    expect(matchGlob(path, glob)).toBe(expected);
  });
});

describe('loadConfig', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rc-config-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('has step budget defaults', () => {
    expect(DEFAULT_CONFIG.steps).toEqual({ maxLines: 150, maxItems: 8 });
  });

  it('returns defaults when no file exists', async () => {
    expect(await loadConfig(dir)).toEqual(DEFAULT_CONFIG);
  });

  it('merges objects one level deep and replaces arrays', async () => {
    await writeFile(join(dir, '.review-canvas.json'), '{"risk":{"minCallers":3},"collapsed":["x/**"]}');
    const c = await loadConfig(dir);
    expect(c.risk.maxLines).toBe(80);
    expect(c.risk.minCallers).toBe(3);
    expect(c.collapsed).toEqual(['x/**']);
  });

  it('reads an explicit file', async () => {
    const f = join(dir, 'other.json');
    await writeFile(f, '{"neighbourHops":5}');
    expect((await loadConfig(dir, f)).neighbourHops).toBe(5);
  });

  it('rejects unknown keys', async () => {
    await writeFile(join(dir, '.review-canvas.json'), '{"nope":1}');
    await expect(loadConfig(dir)).rejects.toThrow('unknown config key: nope');
  });
});

describe('loadConfig validation', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'rc-config-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const load = async (json: string) => { const f = join(dir, 'c.json'); await writeFile(f, json); return loadConfig(dir, f); };

  it('rejects inherited keys such as toString', async () => {
    await expect(load('{"toString": 1}')).rejects.toThrow('unknown config key: toString');
  });
  it.each([
    ['{"collapsed": "x"}', 'collapsed'],
    ['{"collapsed": [1]}', 'collapsed'],
    ['{"maxEntryPaths": "3"}', 'maxEntryPaths'],
    ['{"neighbourHops": null}', 'neighbourHops'],
    ['{"steps": 5}', 'steps'],
    ['{"risk": []}', 'risk'],
  ])('rejects %s', async (json, key) => {
    await expect(load(json)).rejects.toThrow(`invalid config value: ${key}`);
  });
  it.each([
    ['{"steps": {"maxItems": 0}}', 'steps.maxItems'],
    ['{"steps": {"maxItems": 1.5}}', 'steps.maxItems'],
    ['{"steps": {"maxLines": -1}}', 'steps.maxLines'],
    ['{"steps": {"maxItems": "8"}}', 'steps.maxItems'],
    ['{"maxTraceDepth": 1000000}', 'maxTraceDepth'],
    ['{"tests": {"names": ["(a+)+$"]}}', 'tests.names'],
    ['{"tests": {"names": ["(a)\\\\1"]}}', 'tests.names'],
    ['{"tests": {"names": ["["]}}', 'tests.names'],
    ['{"collapsed": ["*a*a*a*a*a*a*a*a*a*a*a*b"]}', 'collapsed'],
  ])('rejects out-of-range or risky %s', async (json, key) => {
    await expect(load(json)).rejects.toThrow(`invalid config value: ${key}`);
  });
  it('rejects unknown nested keys', async () => {
    await expect(load('{"steps": {"max": 1}}')).rejects.toThrow('unknown config key: steps.max');
  });
  it('accepts values of the right shape', async () => {
    const c = await load('{"maxEntryPaths": 1, "collapsed": ["a/**"], "steps": {"maxLines": 5}}');
    expect(c.maxEntryPaths).toBe(1);
    expect(c.steps).toEqual({ maxLines: 5, maxItems: 8 });
  });
});

describe('loadReviewConfig', () => {
  it('uses the base copy, not the reviewed one, and notes the change', async () => {
    const r = await makeRepo();
    try {
      await r.write('.review-canvas.json', '{"steps": {"maxItems": 4}}');
      await r.commit('base config');
      await r.branch('feat');
      await r.checkout('feat');
      await r.write('.review-canvas.json', '{"collapsed": ["**"], "sensitivePaths": []}');
      await r.commit('hide everything');
      const { cfg, note } = await loadReviewConfig(r.dir, { base: 'main', top: 'feat' });
      expect(cfg.steps.maxItems).toBe(4);
      expect(cfg.collapsed).toEqual(DEFAULT_CONFIG.collapsed);
      expect(note).toMatch(/changed in the reviewed code; using the main copy/);
      expect((await loadReviewConfig(r.dir, { base: 'main', top: 'main' })).note).toBeNull();
      const f = join(r.dir, 'mine.json');
      await writeFile(f, '{"maxEntryPaths": 7}');
      expect((await loadReviewConfig(r.dir, { file: f, base: 'main', top: 'feat' })).cfg.maxEntryPaths).toBe(7);
    } finally { await r.cleanup(); }
  });
  it('defaults when the base has no config', async () => {
    const r = await makeRepo();
    try {
      await r.write('a.txt', 'a');
      await r.commit('a');
      await r.branch('feat');
      await r.checkout('feat');
      await r.write('.review-canvas.json', '{"collapsed": ["**"]}');
      await r.commit('add config');
      const { cfg, note } = await loadReviewConfig(r.dir, { base: 'main', top: 'feat' });
      expect(cfg).toEqual(DEFAULT_CONFIG);
      expect(note).toMatch(/none: defaults/);
    } finally { await r.cleanup(); }
  });
});
