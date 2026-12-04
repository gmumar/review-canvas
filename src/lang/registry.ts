import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Parser from 'web-tree-sitter';
import type { LanguageId } from '../graph/types.ts';

export const LANGUAGES: Record<LanguageId, { extensions: string[]; wasm: string; queryDirs: string[] }> = {
  python: { extensions: ['.py', '.pyi'], wasm: 'tree-sitter-python.wasm', queryDirs: ['python'] },
  javascript: { extensions: ['.js', '.mjs', '.cjs', '.jsx'], wasm: 'tree-sitter-javascript.wasm', queryDirs: ['javascript'] },
  typescript: { extensions: ['.ts', '.mts', '.cts'], wasm: 'tree-sitter-typescript.wasm', queryDirs: ['typescript', 'javascript'] },
  tsx: { extensions: ['.tsx'], wasm: 'tree-sitter-tsx.wasm', queryDirs: ['typescript', 'javascript'] },
  go: { extensions: ['.go'], wasm: 'tree-sitter-go.wasm', queryDirs: ['go'] },
  rust: { extensions: ['.rs'], wasm: 'tree-sitter-rust.wasm', queryDirs: ['rust'] },
  java: { extensions: ['.java'], wasm: 'tree-sitter-java.wasm', queryDirs: ['java'] },
  c: { extensions: ['.c', '.h'], wasm: 'tree-sitter-c.wasm', queryDirs: ['c'] },
};

export interface LoadedLanguage {
  id: LanguageId;
  parser: Parser;
  tags: Parser.Query;
  imports: Parser.Query | null;
  flow: Parser.Query | null;
  entries: Parser.Query | null;
}

const QUERIES_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'queries');
const require = createRequire(import.meta.url);

const byExtension = new Map<string, LanguageId>();
for (const [id, def] of Object.entries(LANGUAGES) as [LanguageId, (typeof LANGUAGES)[LanguageId]][]) {
  for (const ext of def.extensions) byExtension.set(ext, id);
}

export function languageForPath(path: string): LanguageId | null {
  return byExtension.get(extname(path).toLowerCase()) ?? null;
}

function readQuery(dir: string, file: string): string | null {
  const p = join(QUERIES_ROOT, dir, file);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

let initPromise: Promise<void> | null = null;
const cache = new Map<LanguageId, Promise<LoadedLanguage>>();

async function load(id: LanguageId): Promise<LoadedLanguage> {
  initPromise ??= Parser.init();
  await initPromise;
  const def = LANGUAGES[id];
  const language = await Parser.Language.load(require.resolve(`tree-sitter-wasms/out/${def.wasm}`));
  const parser = new Parser();
  parser.setLanguage(language);

  const tagsText = def.queryDirs
    .flatMap((d) => [readQuery(d, 'tags.scm'), readQuery(d, 'extra-tags.scm'), readQuery(d, `${id}-tags.scm`)])
    .filter((t): t is string => t !== null)
    .join('\n');
  const importsText = def.queryDirs.map((d) => readQuery(d, 'imports.scm')).find((t) => t !== null) ?? null;
  const flowText = def.queryDirs.map((d) => readQuery(d, 'flow.scm')).find((t) => t !== null) ?? null;
  const entriesText = def.queryDirs.map((d) => readQuery(d, 'entries.scm')).find((t) => t !== null) ?? null;

  return {
    id,
    parser,
    tags: language.query(tagsText),
    imports: importsText === null ? null : language.query(importsText),
    flow: flowText === null ? null : language.query(flowText),
    entries: entriesText === null ? null : language.query(entriesText),
  };
}

export function loadLanguage(id: LanguageId): Promise<LoadedLanguage> {
  let p = cache.get(id);
  if (!p) {
    p = load(id);
    cache.set(id, p);
    p.catch(() => {
      if (cache.get(id) === p) cache.delete(id);
    });
  }
  return p;
}
