/** Pure helpers for the compare chip and dialog. */
export type CompareHead = { kind: 'branch'; name: string } | { kind: 'pr'; number: number; branch?: string } | { kind: 'worktree' };
export interface CompareDto {
  base: string;
  head: CompareHead;
  branches: { name: string; current: boolean; date: string }[];
  dirty: boolean;
  prs: { number: number; title: string; branch: string; base: string }[] | null;
  running: boolean;
}
export interface Opt { value: string; label: string }
export interface OptGroup { label: string | null; options: Opt[] }

/** The select value for a head. */
export const headKey = (h: CompareHead): string => (h.kind === 'worktree' ? 'worktree' : h.kind === 'pr' ? `pr:${h.number}` : `branch:${h.name}`);

/** The head for a select value. */
export function headOf(key: string): CompareHead {
  if (key === 'worktree') return { kind: 'worktree' };
  if (key.startsWith('pr:')) return { kind: 'pr', number: Number(key.slice(3)) };
  return { kind: 'branch', name: key.slice('branch:'.length) };
}

/** The chip text, e.g. `main ← filings`, `main ← current changes`, `main ← #12 Fix x`. */
export function chipLabel(c: CompareDto): string {
  const h = c.head;
  const base = c.base === 'HEAD' ? 'last commit' : c.base;
  if (h.kind === 'worktree') return `${base} ← current changes`;
  if (h.kind === 'branch') return `${base} ← ${h.name}`;
  const title = c.prs?.find((p) => p.number === h.number)?.title;
  return `${base} ← #${h.number}${title ? ` ${title}` : ''}`;
}

/** Options for the Changes select: current changes (when dirty), branches, then pull requests (when listed). */
export function headGroups(c: CompareDto): OptGroup[] {
  const out: OptGroup[] = [];
  const top: Opt[] = c.dirty ? [{ value: 'worktree', label: 'Current changes (uncommitted)' }] : [];
  top.push(...c.branches.map((b) => ({ value: `branch:${b.name}`, label: b.current ? `${b.name} (checked out)` : b.name })));
  out.push({ label: null, options: top });
  if (c.prs !== null && c.prs.length > 0) out.push({ label: 'Pull requests', options: c.prs.map((p) => ({ value: `pr:${p.number}`, label: `#${p.number} ${p.title}` })) });
  return out;
}

/** Options for the Base select: every branch, plus the last commit when the Changes are the work tree. */
export function baseOptions(c: CompareDto, head: CompareHead): Opt[] {
  const opts = c.branches.map((b) => ({ value: b.name, label: b.name }));
  return head.kind === 'worktree' ? [{ value: 'HEAD', label: 'Last commit (HEAD)' }, ...opts] : opts;
}

/** The base to start from for a head: the PR's base, else main/master, else the first branch that is not the head. */
export function defaultBase(c: CompareDto, head: CompareHead): string {
  const names = c.branches.map((b) => b.name);
  if (head.kind === 'pr') {
    const base = c.prs?.find((p) => p.number === head.number)?.base;
    if (base !== undefined && names.includes(base)) return base;
  }
  const main = ['main', 'master'].find((n) => names.includes(n));
  if (main !== undefined && !(head.kind === 'branch' && head.name === main)) return main;
  return names.find((n) => !(head.kind === 'branch' && head.name === n)) ?? '';
}

/** Whether a base value is still offered for a head. */
export const baseValid = (c: CompareDto, head: CompareHead, base: string): boolean => baseOptions(c, head).some((o) => o.value === base);

/** The dialog's starting choice: the live comparison. */
export const startChoice = (c: CompareDto): { base: string; head: CompareHead } => ({ base: c.base, head: c.head });
