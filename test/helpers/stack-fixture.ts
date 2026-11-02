import { makeRepo, type FixtureRepo } from './repo.ts';

export interface ThreeLayerStack {
  repo: FixtureRepo;
  shas: { main: string; feat1: string; feat2: string; feat3: string };
}

/** main <- feat-1 (2 commits) <- feat-2 (1) <- feat-3 (1). Leaves `feat-3` checked out. */
export async function makeThreeLayerStack(): Promise<ThreeLayerStack> {
  const repo = await makeRepo();
  await repo.write('base.txt', 'base\n');
  await repo.write('shared.py', 'def shared():\n    return 1\n');
  const main = await repo.commit('base');
  await repo.git('checkout', '-q', '-b', 'feat-1');
  await repo.write('f1.txt', 'a\n');
  await repo.commit('feat-1 a');
  await repo.write('f1.txt', 'b\n');
  await repo.write('f1.py', 'def one():\n    return 1\n');
  const feat1 = await repo.commit('feat-1 b');
  await repo.git('checkout', '-q', '-b', 'feat-2');
  await repo.write('f2.txt', 'x\n');
  await repo.write('f2.py', 'def two():\n    return 2\n');
  const feat2 = await repo.commit('feat-2');
  await repo.git('checkout', '-q', '-b', 'feat-3');
  await repo.write('f3.txt', 'y\n');
  await repo.write('f3.py', 'def three():\n    return 3\n');
  const feat3 = await repo.commit('feat-3');
  return { repo, shas: { main, feat1, feat2, feat3 } };
}
