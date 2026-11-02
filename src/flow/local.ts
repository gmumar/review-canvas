import type Parser from 'web-tree-sitter';
import type { CommitGraph } from '../graph/load.ts';
import type { GraphSymbol } from '../graph/types.ts';
import type { Repo } from '../git/repo.ts';
import { loadLanguage, type LoadedLanguage } from '../lang/registry.ts';

export interface FlowValue { id: string; name: string; kind: 'param' | 'local' | 'return' | 'call-result'; line: number }
export interface FlowEdge { from: string; to: string; line: number } // certain: same function, from the AST
export interface FlowExit { from: string; callee: string; argIndex: number; line: number } // a value passed into a call
export interface LocalFlow { symbolId: string; values: FlowValue[]; edges: FlowEdge[]; exits: FlowExit[] }

type Node = Parser.SyntaxNode;
interface Call { node: Node; callee: string; args: Node; id: string }

const posKey = (n: Node): string => `${n.startIndex}-${n.endIndex}`;
const within = (inner: Node, outer: Node): boolean => inner.startIndex >= outer.startIndex && inner.endIndex <= outer.endIndex;

/** Identifiers that are member names or keyword-argument names, not value uses. */
function isNameOnly(n: Node): boolean {
  const p = n.parent;
  if (!p) return false;
  if (p.type === 'attribute') return p.childForFieldName('attribute')?.id === n.id;
  if (p.type === 'field_access') return p.childForFieldName('field')?.id === n.id;
  if (p.type === 'keyword_argument') return p.childForFieldName('name')?.id === n.id;
  return false;
}

/** All targets of the assignment that `lhs` belongs to, in order (including blank ones). */
function lhsTargets(lhs: Node): Node[] {
  const p = lhs.parent;
  if (p && (p.type === 'expression_list' || p.type === 'pattern_list' || p.type === 'tuple_pattern')) return p.namedChildren;
  if (p && p.type === 'var_spec') return p.namedChildren.filter((c) => c.type === 'identifier'); // childrenForFieldName is unreliable in 0.22
  return [lhs];
}

export function localFlow(
  lang: LoadedLanguage,
  source: string,
  sym: Pick<GraphSymbol, 'id' | 'startLine' | 'endLine'>,
): LocalFlow {
  const result: LocalFlow = { symbolId: sym.id, values: [], edges: [], exits: [] };
  if (!lang.flow) return result;
  const tree = lang.parser.parse(source);
  if (!tree) return result;
  try {
    const firstRow = sym.startLine - 1;
    const lastRow = sym.endLine - 1;
    const matches = lang.flow.matches(tree.rootNode, {
      startPosition: { row: firstRow, column: 0 },
      endPosition: { row: sym.endLine, column: 0 },
    });
    const rowInRange = (n: Node): boolean => n.startPosition.row >= firstRow && n.startPosition.row <= lastRow;

    // Nested function scopes: every function-like node in range except the symbol's own function
    // (the single outermost one). Captures inside them belong to another function and are dropped.
    const scopeNodes = new Map<string, Node>();
    for (const m of matches) {
      for (const c of m.captures) if (c.name === 'flow.scope' && rowInRange(c.node)) scopeNodes.set(posKey(c.node), c.node);
    }
    const scopeList = [...scopeNodes.values()];
    const outermost = scopeList.filter((s) => !scopeList.some((o) => o !== s && within(s, o)));
    const nested = outermost.length === 1 ? scopeList.filter((s) => s !== outermost[0]) : scopeList;
    const inRange = (n: Node): boolean => rowInRange(n) && !nested.some((s) => within(n, s));

    const params = new Map<string, Node>();
    const assigns = new Map<string, { lhs: Node[]; rhs: Node }>();
    const returns = new Map<string, Node>();
    const callsByKey = new Map<string, { node: Node; callee: Node; args: Node }>();
    const refs = new Map<string, Node>();
    for (const m of matches) {
      const cap = (name: string): Node | undefined => m.captures.find((c) => c.name === name)?.node;
      const param = cap('flow.param');
      const assign = cap('flow.assign');
      const ret = cap('flow.return');
      const call = cap('flow.call');
      const ref = cap('flow.ref');
      if (param && inRange(param)) params.set(posKey(param), param);
      if (assign && inRange(assign)) {
        const lhs = cap('flow.lhs');
        const rhs = cap('flow.rhs');
        if (lhs && rhs && lhs.text !== '_') {
          const entry = assigns.get(posKey(assign)) ?? { lhs: [], rhs };
          entry.lhs.push(lhs);
          assigns.set(posKey(assign), entry);
        }
      }
      if (ret && inRange(ret)) returns.set(posKey(ret), ret);
      if (call && inRange(call)) {
        const callee = cap('flow.callee');
        const args = cap('flow.args');
        if (callee && args) callsByKey.set(posKey(call), { node: call, callee, args });
      }
      if (ref && inRange(ref)) refs.set(posKey(ref), ref);
    }

    // Values: params, then lhs names, then calls and the return.
    const values = new Map<string, FlowValue>();
    const addValue = (v: FlowValue): void => {
      if (!values.has(v.id)) values.set(v.id, v);
    };
    const paramList = [...params.values()].sort((a, b) => a.startIndex - b.startIndex);
    for (const p of paramList) addValue({ id: `param:${p.text}`, name: p.text, kind: 'param', line: p.startPosition.row + 1 });
    const nameOf = new Map<string, string>(); // plain name -> value id
    for (const v of values.values()) nameOf.set(v.name, v.id);
    const assignList = [...assigns.values()].sort((a, b) => a.rhs.startIndex - b.rhs.startIndex);
    for (const a of assignList) {
      for (const l of a.lhs) {
        if (!nameOf.has(l.text)) {
          const id = `local:${l.text}`;
          addValue({ id, name: l.text, kind: 'local', line: l.startPosition.row + 1 });
          nameOf.set(l.text, id);
        }
      }
    }

    const calls: Call[] = [];
    const perLine = new Map<string, number>();
    for (const c of [...callsByKey.values()].sort((a, b) => a.node.startIndex - b.node.startIndex)) {
      const line = c.node.startPosition.row + 1;
      const base = `call:${c.callee.text}@${line}`;
      const n = (perLine.get(base) ?? 0) + 1;
      perLine.set(base, n);
      const id = n === 1 ? base : `${base}#${n}`;
      calls.push({ node: c.node, callee: c.callee.text, args: c.args, id });
      addValue({ id, name: c.callee.text, kind: 'call-result', line });
    }
    const returnList = [...returns.values()].sort((a, b) => a.startIndex - b.startIndex);
    if (returnList.length > 0) addValue({ id: 'return', name: 'return', kind: 'return', line: returnList[0]!.startPosition.row + 1 });
    result.values = [...values.values()];

    // Identifier uses that count: known value names, excluding declaration sites, callee names and member names.
    const skip = new Set<string>();
    for (const p of paramList) skip.add(posKey(p));
    for (const a of assignList) for (const l of a.lhs) skip.add(posKey(l));
    for (const c of callsByKey.values()) skip.add(posKey(c.callee));
    const valueRefs = [...refs.values()]
      .filter((r) => !skip.has(posKey(r)) && !isNameOnly(r) && nameOf.has(r.text))
      .sort((a, b) => a.startIndex - b.startIndex);

    // Innermost call whose argument list contains a node.
    const enclosingArgs = (n: Node, boundary?: Node): Call | undefined => {
      let best: Call | undefined;
      for (const c of calls) {
        if (!within(n, c.args) || (boundary && !within(c.args, boundary))) continue;
        if (!best || c.args.startIndex >= best.args.startIndex) best = c;
      }
      return best;
    };

    const seenEdges = new Set<string>();
    const addEdge = (from: string, to: string, line: number): void => {
      const key = `${from}>${to}`;
      if (from === to || seenEdges.has(key)) return;
      seenEdges.add(key);
      result.edges.push({ from, to, line });
    };
    // Sources of a region: refs and calls not nested inside the arguments of another call within the region.
    const flowInto = (region: Node, to: string, line: number): void => {
      const sources: { start: number; id: string }[] = [];
      for (const r of valueRefs) if (within(r, region) && !enclosingArgs(r, region)) sources.push({ start: r.startIndex, id: nameOf.get(r.text)! });
      for (const c of calls) if (within(c.node, region) && !enclosingArgs(c.node, region)) sources.push({ start: c.node.startIndex, id: c.id });
      for (const s of sources.sort((a, b) => a.start - b.start)) addEdge(s.id, to, line);
    };

    for (const a of assignList) {
      const rhsItems = a.rhs.type === 'expression_list' ? a.rhs.namedChildren : [a.rhs];
      const singleCall = rhsItems.length === 1 && calls.some((c) => posKey(c.node) === posKey(rhsItems[0]!));
      for (const l of a.lhs) {
        const targets = lhsTargets(l);
        const to = nameOf.get(l.text)!;
        const line = l.startPosition.row + 1;
        if (targets.length === rhsItems.length) flowInto(rhsItems[targets.findIndex((t) => t.startIndex === l.startIndex)]!, to, line);
        else if (singleCall) flowInto(rhsItems[0]!, to, line); // multi-value return
      }
    }
    for (const r of returnList) flowInto(r, 'return', r.startPosition.row + 1);

    // Exits: values passed as arguments, grouped by the innermost call that receives them.
    const seenExits = new Set<string>();
    const addExit = (from: string, c: Call, argIndex: number): void => {
      const key = `${from}|${c.id}|${argIndex}`;
      if (seenExits.has(key)) return;
      seenExits.add(key);
      result.exits.push({ from, callee: c.callee, argIndex, line: c.node.startPosition.row + 1 });
    };
    const argIndexOf = (c: Call, n: Node): number =>
      c.args.namedChildren.filter((a) => !a.type.includes('comment')).findIndex((a) => within(n, a));
    const exitSources: { start: number; from: string; call: Call; idx: number }[] = [];
    for (const r of valueRefs) {
      const c = enclosingArgs(r);
      const idx = c ? argIndexOf(c, r) : -1;
      if (c && idx >= 0) exitSources.push({ start: r.startIndex, from: nameOf.get(r.text)!, call: c, idx });
    }
    for (const inner of calls) {
      const c = enclosingArgs(inner.node);
      const idx = c ? argIndexOf(c, inner.node) : -1;
      if (c && idx >= 0) exitSources.push({ start: inner.node.startIndex, from: inner.id, call: c, idx });
    }
    for (const e of exitSources.sort((a, b) => a.start - b.start)) addExit(e.from, e.call, e.idx);
    return result;
  } finally {
    tree.delete();
  }
}

export async function readLocalFlow(repo: Repo, g: CommitGraph, symbolId: string): Promise<LocalFlow> {
  const sym = g.symbols.get(symbolId);
  if (!sym) throw new Error(`unknown symbol: ${symbolId}`);
  const file = g.files.find((f) => f.path === sym.path);
  if (!file || file.lang === null) throw new Error(`no parsed file for symbol: ${symbolId}`);
  let content: Buffer | undefined;
  for await (const b of repo.readBlobs([file.blobSha])) content = b.content;
  if (!content) throw new Error(`blob not found: ${file.blobSha}`);
  return localFlow(await loadLanguage(file.lang), content.toString('utf8'), sym);
}
