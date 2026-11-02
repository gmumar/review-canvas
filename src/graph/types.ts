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
export interface RefFact { name: string; kind: 'call' | 'type' | 'class' | 'implementation'; line: number; enclosing: number | null; member: boolean } // index into symbols
export interface ImportFact { source: string; line: number } // quotes and <> stripped
export interface EntryFact { name: string | null; line: number; kind: 'main' | 'registered' } // name null = the file itself
export interface FileFacts { symbols: SymbolFact[]; refs: RefFact[]; imports: ImportFact[]; entries: EntryFact[] }

export interface CommitFile { path: string; blobSha: string; lang: LanguageId | null; status: 'parsed' | 'skipped' | 'unsupported' | 'failed' }
export interface GraphSymbol extends SymbolFact { id: string; path: string }
export interface Edge { src: string; dst: string; kind: EdgeKind; trust: Trust; source: EdgeSource }
export interface UnresolvedRef { src: string; name: string; kind: RefFact['kind']; path: string; line: number }

export interface PrMeta { number: number; title: string; body: string; url: string; headRefName: string; baseRefName: string }
