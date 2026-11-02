import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { matchGlob } from './glob.ts';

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

/** A user value must have the same shape as the default it replaces. */
function sameShape(def: unknown, value: unknown): boolean {
  if (Array.isArray(def)) return Array.isArray(value) && value.every((v) => typeof v === 'string');
  if (typeof def === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (isPlainObject(def)) return isPlainObject(value);
  return typeof value === typeof def;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export async function loadConfig(repoDir: string, file?: string): Promise<Config> {
  let text: string;
  try {
    text = await readFile(file ?? join(repoDir, '.review-canvas.json'), 'utf8');
  } catch (err) {
    if (!file && (err as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(DEFAULT_CONFIG);
    throw err;
  }
  const user: unknown = JSON.parse(text);
  if (!isPlainObject(user)) throw new Error('config must be a JSON object');
  const merged = structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(user)) {
    if (!Object.hasOwn(DEFAULT_CONFIG, key)) throw new Error(`unknown config key: ${key}`);
    if (!sameShape((DEFAULT_CONFIG as unknown as Record<string, unknown>)[key], value)) throw new Error(`invalid config value: ${key}`);
    const base = merged[key];
    merged[key] = isPlainObject(base) && isPlainObject(value) ? { ...base, ...value } : value;
  }
  return merged as unknown as Config;
}
