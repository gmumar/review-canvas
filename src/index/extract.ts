import { createHash } from 'node:crypto';
import type Parser from 'web-tree-sitter';
import type { EntryFact, FileFacts, ImportFact, RefFact, SymbolFact, SymbolKind } from '../graph/types.ts';
import type { LoadedLanguage } from '../lang/registry.ts';

const SYMBOL_KINDS = new Set<string>(['function', 'method', 'class', 'interface', 'type', 'module', 'constant', 'macro']);
const REF_KINDS = new Set<string>(['call', 'type', 'class', 'implementation']);

/** Leaves that may name a type in any grammar. A plain `identifier` counts only when capitalized, like a class name. */
const USE_LEAF = new Set(['identifier', 'type_identifier']);
const CAPITALIZED = /^[A-Z]/;
/** Ancestors whose names are bindings, not uses: imports (`from x import Client`) and includes. */
const NOT_USE = /import|use_declaration|preproc_include/;
const SELF = new Set(['self', 'this', 'cls', 'super']);

interface Def {
  node: Parser.SyntaxNode;
  name: string;
  nameNode: Parser.SyntaxNode;
  kind: SymbolKind;
}

// Containers are never split into blocks: their members are their own review items.
const NO_BLOCKS = new Set<string>(['class', 'interface', 'module']);

const MEMBER_PREV = new Set(['.', '?.', 'optional_chain', '->', '::']);
const DOTTED = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;

/** The dotted name a member ref is read from: the node before the `.` (or `?.`, `->`, `::`), with `?.` read as `.`. */
function receiverOf(name: Parser.SyntaxNode): string {
  const text = name.previousSibling?.previousSibling?.text.replace(/\?\./g, '.') ?? '';
  return DOTTED.test(text) ? text : '?';
}

const sha1 = (s: string): string => createHash('sha1').update(s).digest('hex');
const posKey = (n: Parser.SyntaxNode): string =>
  `${n.startPosition.row}:${n.startPosition.column}-${n.endPosition.row}:${n.endPosition.column}`;
const stripImport = (s: string): string => s.replace(/^["'<]+|["'>]+$/g, '');

export function extractFile(lang: LoadedLanguage, source: string): FileFacts {
  const tree = lang.parser.parse(source);
  if (!tree) return { symbols: [], refs: [], imports: [], entries: [] };
  try {
    return extractTree(lang, tree.rootNode);
  } finally {
    tree.delete();
  }
}

const WRAPPERS = new Set(['export_statement', 'lexical_declaration', 'variable_declaration']);

/** Decorators (Python, TS members), `#[...]` attributes (Rust) and comments right above a definition: they belong to it but sit outside its node. */
function leadOf(node: Parser.SyntaxNode): Parser.SyntaxNode[] {
  const parent = node.parent;
  let anchor = node;
  let lead: Parser.SyntaxNode[] = [];
  if (parent?.type === 'decorated_definition') {
    lead = parent.namedChildren.filter((c) => c.type === 'decorator');
    anchor = parent;
  } else {
    while (anchor.parent && anchor.parent.parent && (anchor.parent.startIndex === anchor.startIndex || WRAPPERS.has(anchor.parent.type))) anchor = anchor.parent;
    for (let p = anchor.previousSibling; p && (p.type === 'attribute_item' || p.type === 'decorator'); p = p.previousSibling) lead.unshift(p);
  }
  // Comments on their own lines, with no blank line before the next piece.
  let next: Parser.SyntaxNode = parent?.type === 'decorated_definition' ? anchor : (lead[0] ?? anchor);
  const comments: Parser.SyntaxNode[] = [];
  for (let c = next.previousSibling; c && c.type.includes('comment'); c = c.previousSibling) {
    const prev = c.previousSibling;
    const trailing = prev ? endRowOf(prev) === c.startPosition.row : false;
    if (trailing || next.startPosition.row - endRowOf(c) > 1) break;
    comments.unshift(c);
    next = c;
  }
  return [...comments, ...lead];
}

/** Last row of a node. One that ends at column 0 (C `#define`) swallowed its newline, so it ends on the row before. */
const endRowOf = (node: Parser.SyntaxNode): number =>
  node.endPosition.column === 0 && node.endPosition.row > node.startPosition.row ? node.endPosition.row - 1 : node.endPosition.row;

/** First line of a definition, counting its decorators or attributes. */
const startRowOf = (node: Parser.SyntaxNode): number => (leadOf(node)[0] ?? node).startPosition.row;

/** Definitions by name-node position; the widest definition wins (e.g. C: whole function over bare declarator). */
function collectDefs(matches: Parser.QueryMatch[]): Map<string, Def> {
  const defsByKey = new Map<string, Def>();
  for (const m of matches) {
    const nameCap = m.captures.find((c) => c.name === 'name');
    if (!nameCap) continue;
    for (const c of m.captures) {
      if (!c.name.startsWith('definition.')) continue;
      const k = c.name.slice('definition.'.length);
      if (!SYMBOL_KINDS.has(k)) continue;
      const key = posKey(nameCap.node);
      const prev = defsByKey.get(key);
      const wider = prev ? c.node.endIndex - c.node.startIndex - (prev.node.endIndex - prev.node.startIndex) : 1;
      // On a tie a constant yields: `const f = () => {}` is a function, not a value.
      if (!prev || wider > 0 || (wider === 0 && prev.kind === 'constant' && k !== 'constant')) {
        defsByKey.set(key, { node: c.node, name: nameCap.node.text, nameNode: nameCap.node, kind: k as SymbolKind });
      }
    }
  }
  return defsByKey;
}

function extractTree(lang: LoadedLanguage, root: Parser.SyntaxNode): FileFacts {
  const tagMatches = lang.tags.matches(root);
  const defsByKey = collectDefs(tagMatches);
  const rawRefs = new Map<string, { name: string; kind: RefFact['kind']; node: Parser.SyntaxNode; nameNode: Parser.SyntaxNode; line: number; member: boolean; receiver?: string }>();

  for (const m of tagMatches) {
    const nameCap = m.captures.find((c) => c.name === 'name');
    if (!nameCap) continue;
    for (const c of m.captures) {
      if (c.name.startsWith('reference.')) {
        const k = c.name.slice('reference.'.length);
        if (!REF_KINDS.has(k)) continue;
        const line = nameCap.node.startPosition.row + 1;
        const key = `${k}|${posKey(nameCap.node)}`;
        if (rawRefs.has(key)) continue;
        const member = MEMBER_PREV.has(nameCap.node.previousSibling?.type ?? '');
        rawRefs.set(key, {
          name: nameCap.node.text,
          kind: k as RefFact['kind'],
          node: c.node,
          nameNode: nameCap.node,
          line,
          member,
          ...(member ? { receiver: receiverOf(nameCap.node) } : {}),
        });
      }
    }
  }

  // Every other leaf that may name a type becomes a 'use' ref. The resolver keeps only those naming a class, interface or type,
  // so inheritance, annotations and generics link in every language without a query per grammar.
  const taken = new Set([...defsByKey.values()].map((d) => posKey(d.nameNode)));
  for (const r of rawRefs.values()) taken.add(posKey(r.nameNode));
  for (const node of typeUses(root)) {
    const key = posKey(node);
    if (taken.has(key)) continue;
    taken.add(key);
    const member = MEMBER_PREV.has(node.previousSibling?.type ?? '');
    const receiver = member ? receiverOf(node) : undefined;
    if (receiver !== undefined && SELF.has(receiver.split('.')[0]!)) continue;
    rawRefs.set(`use|${key}`, { name: node.text, kind: 'use', node, nameNode: node, line: node.startPosition.row + 1, member, ...(receiver === undefined ? {} : { receiver }) });
  }

  // Outer definitions first, then by start position.
  const defs = [...defsByKey.values()].sort(
    (a, b) => a.node.startIndex - b.node.startIndex || b.node.endIndex - a.node.endIndex,
  );
  const defKeys = new Set(defs.map((d) => posKey(d.node)));

  const symbols: SymbolFact[] = [];
  const seen = new Map<string, number>();
  const stack: { def: Def; index: number; qualifiedName: string }[] = [];
  for (const def of defs) {
    while (
      stack.length > 0 &&
      !(stack[stack.length - 1].def.node.startIndex <= def.node.startIndex && def.node.endIndex <= stack[stack.length - 1].def.node.endIndex)
    ) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    const qualifiedName = parent ? `${parent.qualifiedName}.${def.name}` : def.name;
    if (parent) symbols[parent.index].hasChildren = true;

    const countKey = `${qualifiedName}\0${def.kind}`;
    const ordinal = (seen.get(countKey) ?? 0) + 1;
    seen.set(countKey, ordinal);

    const lead = leadOf(def.node);
    const { all, code } = ownLeaves(def.node, defKeys, posKey(def.nameNode));
    for (const l of [...lead].reverse()) {
      const own = ownLeaves(l, defKeys, '');
      all.unshift(...own.all);
      code.unshift(...own.code);
    }
    symbols.push({
      name: def.name,
      qualifiedName,
      kind: def.kind,
      ordinal,
      startLine: startRowOf(def.node) + 1,
      endLine: endRowOf(def.node) + 1,
      hasChildren: false,
      textHash: sha1(lead.map((l) => l.text).join('\n') + def.node.text),
      tokensHash: sha1(all.join(' ')),
      codeHash: sha1(code.join(' ')),
      codeTokens: code.length,
    });
    stack.push({ def, index: symbols.length - 1, qualifiedName });
  }

  const refs: RefFact[] = [];
  const seenUses = new Set<string>();
  const raw = [...rawRefs.values()].slice(0, MAX_REFS);
  const enclosingOf = innermostDefs(defs.map((d) => d.node), raw.map((r) => r.node));
  for (let k = 0; k < raw.length; k++) {
    const r = raw[k]!;
    const enclosing = enclosingOf[k]!;
    if (r.kind === 'use') {
      // One use per name per symbol is enough to draw the link.
      const k = `${enclosing}|${r.name}|${r.receiver ?? ''}`;
      if (seenUses.has(k)) continue;
      seenUses.add(k);
    }
    refs.push({ name: r.name, kind: r.kind, line: r.line, enclosing, member: r.member, ...(r.receiver === undefined ? {} : { receiver: r.receiver }) });
  }

  const imports: ImportFact[] = [];
  if (lang.imports) {
    const seenImports = new Set<string>();
    for (const m of lang.imports.matches(root)) {
      // `from <module> import <name>`: the name may be a module too, so `<module>.<name>` is imported as well.
      const from = m.captures.find((c) => c.name === 'import.from');
      for (const c of m.captures) {
        if (from && c.name === 'import.name') {
          const key = `name|${posKey(c.node)}`;
          if (seenImports.has(key)) continue;
          seenImports.add(key);
          const base = from.node.text;
          imports.push({ source: `${base}${base.endsWith('.') ? '' : '.'}${c.node.text}`, line: c.node.startPosition.row + 1 });
          continue;
        }
        if (c.name !== 'import.source') continue;
        const key = posKey(c.node);
        if (seenImports.has(key)) continue;
        seenImports.add(key);
        imports.push({ source: stripImport(c.node.text), line: c.node.startPosition.row + 1 });
      }
    }
  }

  const entries: EntryFact[] = [];
  if (lang.entries) {
    const seenEntries = new Set<string>();
    for (const m of lang.entries.matches(root)) {
      for (const c of m.captures) {
        if (c.name !== 'entry.registered' && c.name !== 'entry.main') continue;
        const key = `${c.name}|${posKey(c.node)}`;
        if (seenEntries.has(key)) continue;
        seenEntries.add(key);
        const line = c.node.startPosition.row + 1;
        entries.push(c.name === 'entry.main' ? { name: null, line, kind: 'main' } : { name: c.node.text, line, kind: 'registered' });
      }
    }
  }

  return { symbols, refs, imports, entries };
}

/** Leaves that may name a type, outside imports. */
function typeUses(root: Parser.SyntaxNode): Parser.SyntaxNode[] {
  const out: Parser.SyntaxNode[] = [];
  const cursor = root.walk();
  let done = false;
  while (!done) {
    const node = cursor.currentNode;
    const skip = NOT_USE.test(node.type);
    if (!skip && node.childCount === 0 && USE_LEAF.has(node.type) && (node.type === 'type_identifier' || CAPITALIZED.test(node.text))) out.push(node);
    if (!skip && cursor.gotoFirstChild()) continue;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) {
        done = true;
        break;
      }
    }
  }
  cursor.delete();
  return out;
}

function ownLeaves(def: Parser.SyntaxNode, defKeys: Set<string>, nameKey: string): { all: string[]; code: string[] } {
  const all: string[] = [];
  const code: string[] = [];
  const rootKey = posKey(def);
  const cursor = def.walk();
  let done = false;
  while (!done) {
    const node = cursor.currentNode;
    const key = posKey(node);
    // Skip nested definitions and the definition's own name, so renames keep the same hashes.
    const skip = cursor.nodeId !== def.id && ((defKeys.has(key) && key !== rootKey) || key === nameKey);
    if (!skip && node.childCount === 0) {
      const text = node.text;
      if (text.trim() !== '') {
        all.push(text);
        if (!node.type.includes('comment')) code.push(text);
      }
    }
    if (!skip && cursor.gotoFirstChild()) continue;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) {
        done = true;
        break;
      }
      if (cursor.nodeId === def.id) {
        // back at the root: finished
        done = true;
        break;
      }
    }
  }
  cursor.delete();
  return { all, code };
}

type SymKey = Pick<SymbolFact, 'startLine' | 'endLine' | 'name'>;
type Block = { startLine: number; endLine: number };

function findDef(defs: Def[], sym: SymKey): Def | undefined {
  return defs
    .filter((d) => d.name === sym.name && startRowOf(d.node) + 1 === sym.startLine && endRowOf(d.node) + 1 === sym.endLine)
    .sort((a, b) => b.node.endIndex - b.node.startIndex - (a.node.endIndex - a.node.startIndex))[0];
}

/** Own code leaves of several symbols of one file (as hashed into `codeHash`): one parse for all of them. */
export function symbolTokensMany(lang: LoadedLanguage, source: string, syms: SymKey[]): string[][] {
  const tree = lang.parser.parse(source);
  if (!tree) return syms.map(() => []);
  try {
    const defs = [...collectDefs(lang.tags.matches(tree.rootNode)).values()];
    const defKeys = new Set(defs.map((d) => posKey(d.node)));
    return syms.map((sym) => {
      const found = findDef(defs, sym);
      return found ? [...leadOf(found.node).flatMap((l) => ownLeaves(l, defKeys, '').code), ...ownLeaves(found.node, defKeys, posKey(found.nameNode)).code] : [];
    });
  } finally {
    tree.delete();
  }
}

/** Own code leaves of one symbol, found by its rows and name. */
export function symbolTokens(lang: LoadedLanguage, source: string, sym: SymKey): string[] {
  return symbolTokensMany(lang, source, [sym])[0]!;
}

/** The function body of a definition node; for `const g = (a) => {...}` this goes down through the declarator's value. */
function bodyOf(node: Parser.SyntaxNode): Parser.SyntaxNode | null {
  const direct = node.childForFieldName('body');
  if (direct) return direct;
  const FN = /function|lambda|closure|arrow/;
  let value: Parser.SyntaxNode | null = null;
  if (node.type === 'variable_declarator') value = node.childForFieldName('value');
  else value = node.namedChildren.find((c) => c.type === 'variable_declarator')?.childForFieldName('value') ?? null;
  if (value && FN.test(value.type)) {
    const body = value.childForFieldName('body');
    // an expression body (`(a) => a + 1`) has no statements to split
    return body && body.type.includes('block') ? body : null;
  }
  return [...node.namedChildren].reverse().find((c) => c.type.includes('block') || c.type.includes('body')) ?? null;
}

/** Line ranges of the top-level statements in the bodies of several symbols of one file: one parse for all. */
export function symbolBlocksMany(lang: LoadedLanguage, source: string, syms: SymKey[]): Block[][] {
  const tree = lang.parser.parse(source);
  if (!tree) return syms.map(() => []);
  try {
    const defs = [...collectDefs(lang.tags.matches(tree.rootNode)).values()];
    return syms.map((sym) => {
      const found = findDef(defs, sym);
      if (!found || NO_BLOCKS.has(found.kind)) return [];
      const body = bodyOf(found.node);
      if (!body) return [];
      return body.namedChildren
        .filter((c) => !c.type.includes('comment'))
        .map((c) => ({ startLine: c.startPosition.row + 1, endLine: c.endPosition.row + 1 }));
    });
  } finally {
    tree.delete();
  }
}

/** Line ranges of the top-level statements in one symbol's body (comments skipped), found by its rows and name. */
export function symbolBlocks(lang: LoadedLanguage, source: string, sym: SymKey): Block[] {
  return symbolBlocksMany(lang, source, [sym])[0]!;
}

/** A file's refs past this many are dropped, so one crafted file cannot stall indexing. */
const MAX_REFS = 100_000;

type Span = { startIndex: number; endIndex: number };

/**
 * For each ref, the index of the innermost def that contains it (the last one in `defs` order), or null.
 * `defs` are sorted outer-first by start and nest like the syntax tree, so one sweep with a stack of open defs does it:
 * O((defs + refs) log refs) rather than defs × refs.
 */
export function innermostDefs(defs: readonly Span[], refs: readonly Span[]): (number | null)[] {
  const out: (number | null)[] = new Array(refs.length).fill(null);
  const order = refs.map((_, i) => i).sort((a, b) => refs[a]!.startIndex - refs[b]!.startIndex);
  const open: number[] = [];
  let next = 0;
  for (const k of order) {
    const r = refs[k]!;
    // Defs that ended before this ref starts can contain no later ref either.
    const closeBefore = (at: number): void => { while (open.length > 0 && defs[open.at(-1)!]!.endIndex <= at) open.pop(); };
    while (next < defs.length && defs[next]!.startIndex <= r.startIndex) {
      closeBefore(defs[next]!.startIndex);
      open.push(next++);
    }
    closeBefore(r.startIndex);
    for (let j = open.length - 1; j >= 0; j--) {
      const d = defs[open[j]!]!;
      if (d.startIndex <= r.startIndex && r.endIndex <= d.endIndex) { out[k] = open[j]!; break; }
    }
  }
  return out;
}
