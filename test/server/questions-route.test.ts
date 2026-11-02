import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { registerQuestionRoute } from '../../src/server/questions-route.ts';
import { startServer } from '../../src/server/http.ts';
import { openSession } from '../../src/session/session.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

registerQuestionRoute();
const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

async function setup() {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-q-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const server = await startServer(session);
  cleanups.push(async () => { await server.close(); session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true }); });
  const post = (token: string | null, body: unknown) => fetch(`${server.url}/api/questions`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token === null ? {} : { Authorization: `Bearer ${token}` }) },
  });
  return { session, server, post };
}

test('missing or wrong token gets 401 and creates no question', async () => {
  const { session, post } = await setup();
  for (const tok of [null, 'wrong']) {
    expect((await post(tok, { target: 'f1.py', text: 'why?' })).status).toBe(401);
  }
  expect(session.annotations.questions()).toHaveLength(0);
});

test('a bare path target is stored as file:<path>', async () => {
  const { session, server, post } = await setup();
  const res = await post(server.token, { target: 'f1.py', text: 'why?' });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { target: string }).target).toBe('file:f1.py');
  expect(session.annotations.questions().map(q => q.target)).toEqual(['file:f1.py']);
  expect((await post(server.token, { target: 'nope.py', text: 'x' })).status).toBe(400);
});
