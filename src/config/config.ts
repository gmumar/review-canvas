import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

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
    if (!(key in DEFAULT_CONFIG)) throw new Error(`unknown config key: ${key}`);
    const base = merged[key];
    merged[key] = isPlainObject(base) && isPlainObject(value) ? { ...base, ...value } : value;
  }
  return merged as unknown as Config;
}
