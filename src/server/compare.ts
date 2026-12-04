import type { ReviewSession } from '../session/session.ts';
import type { GhRunner } from '../stack/github.ts';

export type CompareHead =
  | { kind: 'branch'; name: string }
  | { kind: 'pr'; number: number; branch: string }
  | { kind: 'worktree' };

export interface CompareChoice { base: string; head: CompareHead }

/** What the compare route needs from the process that started the server. */
export interface CompareHost {
  repoDir: string; fetch: boolean; gh: GhRunner;
  /** What the first session shows. */
  initial: CompareChoice;
  /** Opens a session on a new comparison. `label` names the top layer (snapshots and fetched PR heads have no branch). */
  open(a: { top: string; base: string; label?: string }): Promise<ReviewSession>;
}

/** Per-server compare state: what is shown now, whether a swap is running, and a short PR list cache. */
export interface CompareState {
  host: CompareHost;
  current: CompareChoice;
  running: boolean;
  prs: { at: number; list: { number: number; title: string; branch: string; base: string }[] | null } | null;
}

export const createCompareState = (host: CompareHost): CompareState => ({ host, current: host.initial, running: false, prs: null });
