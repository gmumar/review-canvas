import type Parser from 'web-tree-sitter';
import type { LoadedLanguage } from '../lang/registry.ts';

/** Top-level node types that are imports (or the package line), per language. */
const IMPORT_TYPES = new Set([
  'import_statement', 'import_from_statement', 'future_import_statement', // python, js, ts
  'package_clause', 'import_declaration', // go
  'use_declaration', 'extern_crate_declaration', // rust
  'package_declaration', // java (import_declaration is shared with go)
  'preproc_include', // c
]);

export interface Outline { imports: number[]; other: number[] }

/** `export * from 'x'` and `export { a } from 'x'` are imports too. */
const isImport = (n: Parser.SyntaxNode): boolean =>
  IMPORT_TYPES.has(n.type) || (n.type === 'export_statement' && n.childForFieldName('source') !== null);

/**
 * Where the non-symbol lines of a file are (1-based line numbers).
 * `imports`: import, include, package and use lines. `other`: top-level code that no symbol and no import covers
 * (`if __name__ == "__main__":`, top-level calls, `export default X`). Comments and blank lines are in neither.
 */
export function fileOutline(lang: LoadedLanguage, source: string, symbolRanges: { startLine: number; endLine: number }[]): Outline {
  const tree = lang.parser.parse(source);
  if (!tree) return { imports: [], other: [] };
  try {
    const inSymbol = (n: number): boolean => symbolRanges.some((r) => n >= r.startLine && n <= r.endLine);
    const imports: number[] = [];
    const other: number[] = [];
    for (const c of tree.rootNode.namedChildren) {
      if (/comment/.test(c.type)) continue;
      const imp = isImport(c);
      // A node that ends at column 0 (a C `#include`) includes its newline: the last line is the one before.
      const end = c.endPosition.column === 0 && c.endPosition.row > c.startPosition.row ? c.endPosition.row : c.endPosition.row + 1;
      for (let n = c.startPosition.row + 1; n <= end; n++) {
        if (imp) imports.push(n);
        else if (!inSymbol(n)) other.push(n);
      }
    }
    return { imports, other };
  } finally {
    tree.delete();
  }
}
