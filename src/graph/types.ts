export type LanguageId = 'python' | 'javascript' | 'typescript' | 'tsx' | 'go' | 'rust' | 'java' | 'c';
export type Trust = 'certain' | 'likely' | 'ai';
export type EdgeKind = 'contains' | 'calls' | 'references' | 'imports';
export type EdgeSource = 'ast' | 'rule';
export type SymbolKind = 'function' | 'method' | 'class' | 'interface' | 'type' | 'module' | 'constant' | 'macro';

export interface SymbolFact {
  name: string; qualifiedName: string; kind: SymbolKind; ordinal: number;
  startLine: number; endLine: number; hasChildren: boolean;
  textHash: string;   // sha1(node.text)
  tokensHash: string; // sha1 of own leaf tokens incl. comments, joined by ' '
  codeHash: string;   // sha1 of own leaf tokens excl. comments
  codeTokens: number; // count of own non-comment leaf tokens, name excluded
}
/**
 * `enclosing` is an index into symbols. `receiver` is set on member refs only: the dotted name the member is read from
 * (`services`, `os.environ`, `self`), or `?` when that is not a plain dotted name (`make().run()`).
 */
export interface RefFact { name: string; kind: 'call' | 'type' | 'class' | 'implementation' | 'use'; line: number; enclosing: number | null; member: boolean; receiver?: string }
export interface ImportFact { source: string; line: number } // quotes and <> stripped
export interface EntryFact { name: string | null; line: number; kind: 'main' | 'registered' } // name null = the file itself
export interface FileFacts { symbols: SymbolFact[]; refs: RefFact[]; imports: ImportFact[]; entries: EntryFact[] }

export interface CommitFile { path: string; blobSha: string; lang: LanguageId | null; status: 'parsed' | 'skipped' | 'unsupported' | 'failed' }
export interface GraphSymbol extends SymbolFact { id: string; path: string }
export interface Edge { src: string; dst: string; kind: EdgeKind; trust: Trust; source: EdgeSource }
export interface UnresolvedRef { src: string; name: string; kind: RefFact['kind']; path: string; line: number; member: boolean; receiver: string | null }

export interface PrMeta { number: number; title: string; body: string; url: string; headRefName: string; baseRefName: string }
