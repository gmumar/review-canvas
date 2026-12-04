import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { matchGlob } from './glob.ts';

const run = promisify(execFile);

export interface Config {
  collapsed: string[]; // generated, lock and vendored files
  tests: { paths: string[]; names: string[] }; // names are RegExp sources tested against symbol names
  sensitivePaths: string[];
  risk: { maxLines: number; minCallers: number };
  neighbourHops: number;
  maxEntryPaths: number;
  maxTraceDepth: number;
  mechanicalMin: number;
  steps: { maxLines: number; maxItems: number }; // review-step budget
}

export const DEFAULT_CONFIG: Config = {
  collapsed: [
    '**/package-lock.json', '**/yarn.lock', '**/pnpm-lock.yaml', '**/Cargo.lock', '**/go.sum', '**/poetry.lock',
    '**/vendor/**', '**/node_modules/**', '**/dist/**', '**/*.min.js', '**/*.generated.*', '**/*_pb2.py', '**/*.pb.go',
  ],
  tests: {
    paths: [
      '**/test/**', '**/tests/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*',
      '**/*_test.go', '**/test_*.py', '**/*_test.py', '**/src/test/**',
    ],
    names: ['^[Tt]est', '^tests?$'],
  },
  sensitivePaths: [
    '**/auth/**', '**/*auth*.*', '**/security/**', '**/crypto/**', '**/*crypto*.*', '**/migrations/**',
    '**/*.sql', '**/payment*/**', '**/billing/**', '**/.github/workflows/**', '**/Dockerfile',
  ],
  risk: { maxLines: 80, minCallers: 10 },
  neighbourHops: 2,
  maxEntryPaths: 3,
  maxTraceDepth: 6,
  mechanicalMin: 3,
  steps: { maxLines: 150, maxItems: 8 },
};

/** Whether a path falls under the `collapsed` globs (generated, lock and vendored files). */
export function isCollapsed(path: string, cfg: Pick<Config, 'collapsed'>): boolean {
  return cfg.collapsed.some((g) => matchGlob(path, g));
}

/** Inclusive integer ranges for every number in the config. */
const RANGES: Record<string, [number, number]> = {
  'risk.maxLines': [1, 1_000_000], 'risk.minCallers': [0, 1_000_000],
  neighbourHops: [0, 10], maxEntryPaths: [1, 100], maxTraceDepth: [0, 50], mechanicalMin: [1, 100_000],
  'steps.maxLines': [1, 1_000_000], 'steps.maxItems': [1, 1000],
};
const MAX_LIST = 500;
const MAX_PATTERN = 300;
const MAX_STARS = 10;
const MAX_NAME_PATTERNS = 50;
const MAX_NAME_PATTERN = 200;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Checks one user value against its default's shape and the limits above. Throws on a bad value. */
function check(key: string, def: unknown, value: unknown): void {
  const bad = (why: string): never => { throw new Error(`invalid config value: ${key} (${why})`); };
  if (Array.isArray(def)) {
    if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) bad('must be a list of strings');
    const list = value as string[];
    if (key === 'tests.names') {
      if (list.length > MAX_NAME_PATTERNS) bad(`at most ${MAX_NAME_PATTERNS} patterns`);
      for (const n of list) {
        if (n.length > MAX_NAME_PATTERN) bad(`a pattern is longer than ${MAX_NAME_PATTERN} characters`);
        // Back-references and nested quantifiers are what make a regex slow; names need neither.
        if (/\\[1-9k]|\)[*+?{]/.test(n)) bad(`pattern ${JSON.stringify(n)} uses a back-reference or a repeated group`);
        try { new RegExp(n); } catch { bad(`pattern ${JSON.stringify(n)} is not a valid regular expression`); }
      }
    } else {
      if (list.length > MAX_LIST) bad(`at most ${MAX_LIST} globs`);
      for (const g of list) {
        if (g.length > MAX_PATTERN) bad(`a glob is longer than ${MAX_PATTERN} characters`);
        if ((g.match(/\*/g) ?? []).length > MAX_STARS) bad(`a glob has more than ${MAX_STARS} stars`);
      }
    }
    return;
  }
  if (typeof def === 'number') {
    const [lo, hi] = RANGES[key] ?? [0, 1_000_000];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < lo || value > hi) bad(`must be a whole number from ${lo} to ${hi}`);
    return;
  }
  if (isPlainObject(def)) {
    if (!isPlainObject(value)) bad('must be an object');
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!Object.hasOwn(def, k)) throw new Error(`unknown config key: ${key}.${k}`);
      check(`${key}.${k}`, def[k], v);
    }
    return;
  }
  if (typeof value !== typeof def) bad(`must be a ${typeof def}`);
}

/** Parses config JSON over the defaults. Throws on unknown keys and on bad values. */
export function parseConfig(text: string): Config {
  const user: unknown = JSON.parse(text);
  if (!isPlainObject(user)) throw new Error('config must be a JSON object');
  const merged = structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(user)) {
    if (!Object.hasOwn(DEFAULT_CONFIG, key)) throw new Error(`unknown config key: ${key}`);
    check(key, (DEFAULT_CONFIG as unknown as Record<string, unknown>)[key], value);
    const base = merged[key];
    merged[key] = isPlainObject(base) && isPlainObject(value) ? { ...base, ...value } : value;
  }
  return merged as unknown as Config;
}

/** The config from `file`, else from .review-canvas.json in the work tree, else the defaults. */
export async function loadConfig(repoDir: string, file?: string): Promise<Config> {
  let text: string;
  try {
    text = await readFile(file ?? join(repoDir, CONFIG_FILE), 'utf8');
  } catch (err) {
    if (!file && (err as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(DEFAULT_CONFIG);
    throw err;
  }
  return parseConfig(text);
}

export const CONFIG_FILE = '.review-canvas.json';

/** A file's text at a commit, or null when the commit has no such file. */
async function textAt(repoDir: string, rev: string, path: string): Promise<string | null> {
  if (rev.startsWith('-')) return null;
  try {
    return (await run('git', ['-C', repoDir, 'cat-file', 'blob', `${rev}:${path}`], { maxBuffer: 1024 * 1024 })).stdout;
  } catch {
    return null;
  }
}

/**
 * The config for reviewing `top` against `base`. `file` (--config) wins. Otherwise the copy in the base commit is
 * used, never the one in the changes under review: a branch must not be able to hide its own changes (by marking
 * them collapsed or tests) or switch off risk flags. `note` says so when the reviewed changes edit the config.
 */
export async function loadReviewConfig(repoDir: string, opts: { file?: string; base: string; top: string }): Promise<{ cfg: Config; note: string | null }> {
  if (opts.file !== undefined) return { cfg: await loadConfig(repoDir, opts.file), note: null };
  const atBase = await textAt(repoDir, opts.base, CONFIG_FILE);
  const atTop = await textAt(repoDir, opts.top, CONFIG_FILE);
  const cfg = atBase === null ? structuredClone(DEFAULT_CONFIG) : parseConfig(atBase);
  const note = atTop !== atBase
    ? `${CONFIG_FILE} is changed in the reviewed code; using the ${opts.base} copy${atBase === null ? ' (none: defaults)' : ''}. Pass --config to choose one.`
    : null;
  return { cfg, note };
}
