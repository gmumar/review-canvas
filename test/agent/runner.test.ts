import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { AgentRunner, type AgentState, type RunnerOptions } from '../../src/agent/runner.ts';
import { openSession, type ReviewSession } from '../../src/session/session.ts';
import { makeThreeLayerStack } from '../helpers/stack-fixture.ts';

const offlineGh = async (): Promise<string> => { throw new Error('offline'); };
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  delete process.env.REVIEW_CANVAS_HOME;
});

const TWO = 'sym:f2.py#two:function';
// Template quoting: the whole script is one single-quoted word, so inner single quotes become double quotes.
const sq = (s: string): string => `'${s.replaceAll("'", '"')}'`;

async function setup(
  command: string,
  extra: Partial<RunnerOptions> = {},
): Promise<{ session: ReviewSession; runner: AgentRunner; events: AgentState[]; configDir: string }> {
  const { repo: r } = await makeThreeLayerStack();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-runner-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
  const session = await openSession({ repoDir: r.dir, top: 'feat-3', fetch: false, gh: offlineGh });
  const configDir = path.join(tmp, 'cfg');
  const runner = new AgentRunner({
    session, repoDir: r.dir, url: 'http://127.0.0.1:9999', token: 'tok123', configDir,
    loadSettings: async () => ({ command }), maxRunMs: 20_000, killGraceMs: 100, ...extra,
  });
  const events: AgentState[] = [];
  session.events.on('agent', (s: AgentState) => events.push(s));
  cleanups.push(async () => {
    await runner.close(); session.close(); await r.cleanup(); await fs.rm(tmp, { recursive: true, force: true });
  });
  return { session, runner, events, configDir };
}

async function waitFor(cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}
const node = (script: string, tail = ''): string => `${process.execPath} -e ${sq(script)} ${tail}`.trim();
const finished = (runner: AgentRunner, id: number) => waitFor(() => runner.state().last?.id === id);

test('{prompt} reaches the child as one argv entry', async () => {
  const { runner } = await setup(node('console.log(process.argv[1])', '{prompt}'));
  runner.run({ jobs: ['gaps', 'describe'] });
  await finished(runner, 1);
  const { buildPrompt } = await import('../../src/agent/jobs.ts');
  expect(runner.state().last).toMatchObject({ ok: true, exitCode: 0, error: null });
  expect(runner.state().log).toEqual(buildPrompt({ jobs: ['gaps', 'describe'] }).split('\n'));
});

test('hostile text in a placeholder value reaches the child byte for byte', async () => {
  const token = 'a\'$(rm -rf ~) `ls` "q" ~\nb';
  const read = 'JSON.parse(require("fs").readFileSync(process.argv[2], "utf8")).mcpServers["review-canvas"].headers.Authorization';
  const { runner } = await setup(node(`console.log(process.argv[1]); console.log(JSON.stringify(${read}))`, '{token} {mcp_config}'), { token });
  runner.run({ test: true });
  await finished(runner, 1);
  expect(runner.state().last).toMatchObject({ ok: true, exitCode: 0 });
  expect(runner.state().log.slice(0, 2)).toEqual(token.split('\n'));
  expect(JSON.parse(runner.state().log[2]!)).toBe(`Bearer ${token}`);
});

test('without {prompt} the child gets the prompt on stdin', async () => {
  const { runner } = await setup(node("process.stdin.pipe(process.stdout)"));
  runner.run({ test: true });
  await finished(runner, 1);
  const { buildPrompt } = await import('../../src/agent/jobs.ts');
  expect(runner.state().last?.ok).toBe(true);
  expect(runner.state().log).toEqual(buildPrompt({ test: true }).split('\n'));
});

test('each run gets a private folder as its cwd, holding a 0600 mcp.json, removed when the run ends', async () => {
  const script = 'const fs=require("fs");const st=fs.statSync(process.argv[1]);const d=fs.statSync(process.cwd());'
    + 'console.log(JSON.stringify({cfg:process.argv[1],cwd:process.cwd(),mode:st.mode&0o777,dir:d.mode&0o777,body:JSON.parse(fs.readFileSync(process.argv[1],"utf8"))}))';
  const { runner, configDir } = await setup(node(script, '{mcp_config}'));
  runner.run({ test: true });
  await finished(runner, 1);
  runner.run({ test: true });
  await finished(runner, 2);
  expect(runner.state().last).toMatchObject({ ok: true, exitCode: 0 });
  const got = JSON.parse(runner.state().log[0]!) as { cfg: string; cwd: string; mode: number; dir: number; body: unknown };
  expect(got.mode).toBe(0o600);
  expect(got.dir).toBe(0o700);
  expect(path.basename(path.dirname(got.cfg))).toBe(path.basename(got.cwd));
  expect(path.dirname(got.cwd)).toBe(await fs.realpath(configDir));
  expect(got.body).toEqual({
    mcpServers: { 'review-canvas': { type: 'http', url: 'http://127.0.0.1:9999/mcp', headers: { Authorization: 'Bearer tok123' } } },
  });
  await expect(fs.stat(got.cwd)).rejects.toThrow();
  expect(await fs.readdir(configDir)).toEqual([]);
});

test('child env is an allowlist plus the MCP url, token and repo', async () => {
  process.env.RC_TEST_SECRET = 'leak';
  process.env.RC_TEST_EXTRA = 'wanted';
  try {
    const show = node('const e=process.env;console.log(JSON.stringify(Object.fromEntries(["REVIEW_CANVAS_MCP_URL","REVIEW_CANVAS_TOKEN","REVIEW_CANVAS_REPO","REVIEW_CANVAS_HOME","PATH","RC_TEST_EXTRA","RC_TEST_SECRET"].map(k=>[k,e[k]]))))');
    const { runner } = await setup(show, { loadSettings: async () => ({ command: show, env: ['RC_TEST_EXTRA'] }) });
    runner.run({ test: true });
    await finished(runner, 1);
    const env = JSON.parse(runner.state().log[0]!) as Record<string, string>;
    expect(env.REVIEW_CANVAS_MCP_URL).toBe('http://127.0.0.1:9999/mcp');
    expect(env.REVIEW_CANVAS_TOKEN).toBe('tok123');
    expect(await fs.realpath(env.REVIEW_CANVAS_REPO!)).toBe(await fs.realpath((runner as unknown as { o: RunnerOptions }).o.repoDir));
    expect(env.PATH).toBe(process.env.PATH);
    expect(env.RC_TEST_EXTRA).toBe('wanted');
    expect(env.RC_TEST_SECRET).toBeUndefined();
    expect(env.REVIEW_CANVAS_HOME).toBeUndefined();
  } finally {
    delete process.env.RC_TEST_SECRET;
    delete process.env.RC_TEST_EXTRA;
  }
});

test('stop() also kills the agent\'s children', async () => {
  const spawnKid = 'const k=require("child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});console.log(k.pid);setInterval(()=>{},1000)';
  const { runner } = await setup(node(spawnKid));
  runner.run({ test: true });
  await waitFor(() => runner.state().log.length > 0);
  const kid = Number(runner.state().log[0]);
  expect(() => process.kill(kid, 0)).not.toThrow();
  runner.stop();
  await finished(runner, 1);
  await waitFor(() => { try { process.kill(kid, 0); return false; } catch { return true; } });
});

test('a missing program gives command not found', async () => {
  const { runner } = await setup('definitely-not-a-program-xyz {prompt}');
  runner.run({ test: true });
  await finished(runner, 1);
  expect(runner.state().last).toMatchObject({ ok: false, error: 'command not found: definitely-not-a-program-xyz' });
});

test('a non-zero exit gives the exit code', async () => {
  const { runner } = await setup(node('process.exit(3)'));
  runner.run({ test: true });
  await finished(runner, 1);
  expect(runner.state().last).toMatchObject({ ok: false, exitCode: 3, error: 'exited with code 3' });
});

test('a bad command template fails the run, not the server', async () => {
  const { runner } = await setup("node 'unclosed");
  runner.run({ test: true });
  await finished(runner, 1);
  expect(runner.state().last).toMatchObject({ ok: false, error: 'unclosed quote' });
});

test('a hung child is killed by the timeout', async () => {
  const { runner } = await setup(node('setInterval(()=>{},1000)'), { maxRunMs: 200 });
  runner.run({ test: true });
  await finished(runner, 1);
  expect(runner.state().last?.error).toMatch(/^timed out/);
  expect(runner.state().last?.ok).toBe(false);
});

test('stop() kills a child that ignores SIGTERM', async () => {
  const { runner } = await setup(node("process.on('SIGTERM',()=>{});console.log('up');setInterval(()=>{},1000)"));
  runner.run({ test: true });
  await waitFor(() => runner.state().log.includes('up'));
  runner.run({ jobs: ['gaps'] });
  runner.stop();
  await finished(runner, 1);
  expect(runner.state().last).toMatchObject({ stopped: true, error: 'stopped', ok: false });
  expect(runner.state().queued).toEqual([]);
  expect(runner.state().running).toBeNull();
});

test('close() leaves no child process behind', async () => {
  const { runner } = await setup(node("console.log(process.pid);process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"));
  runner.run({ test: true });
  await waitFor(() => runner.state().log.length > 0);
  const pid = Number(runner.state().log[0]);
  await runner.close();
  expect(() => process.kill(pid, 0)).toThrow();
});

test('queue: questions merge, equal job requests are dropped', async () => {
  const { runner } = await setup(node('setInterval(()=>{},1000)'));
  runner.run({ test: true });
  for (const n of [1, 2, 3, 4, 5]) runner.run({ questions: [n] });
  runner.run({ jobs: ['gaps'] });
  runner.run({ jobs: ['gaps'] });
  expect(runner.state().queued).toEqual([{ questions: [1, 2, 3, 4, 5] }, { jobs: ['gaps'] }]);
  expect(runner.state().running?.request).toEqual({ test: true });
});

test('queued requests run one after another', async () => {
  const { runner } = await setup(node('console.log(1)'));
  runner.run({ test: true });
  runner.run({ jobs: ['gaps'] });
  await finished(runner, 2);
  expect(runner.state().queued).toEqual([]);
  expect(runner.state().last?.request).toEqual({ jobs: ['gaps'] });
});

test('autoAnswer: asking a question starts a run for it', async () => {
  const { session, runner } = await setup(node('console.log(1)'), { autoAnswer: true });
  const q = session.ask(TWO, 'what?');
  await finished(runner, 1);
  expect(runner.state().last?.request).toEqual({ questions: [q.id] });
});

test('no autoAnswer: a question does not start a run', async () => {
  const { session, runner } = await setup(node('console.log(1)'));
  session.ask(TWO, 'what?');
  await new Promise(r => setTimeout(r, 100));
  expect(runner.state().running).toBeNull();
  expect(runner.state().last).toBeNull();
});

test('big output keeps 200 short lines and does not flood events', async () => {
  const { runner, events } = await setup(node("const l='x'.repeat(5000)+'\\n';for(let i=0;i<5000;i++)process.stdout.write(l)"));
  runner.run({ test: true });
  await finished(runner, 1);
  const st = runner.state();
  expect(st.log.length).toBe(200);
  expect(st.log.every(l => l.length <= 2000)).toBe(true);
  expect(events.length).toBeLessThan(50);
  expect(events.at(-1)!.last?.id).toBe(1);
  expect(events.at(-1)!.running).toBeNull();
}, 30_000);

test('stderr lines are prefixed', async () => {
  const { runner } = await setup(node("console.error('oops')"));
  runner.run({ test: true });
  await finished(runner, 1);
  expect(runner.state().log).toEqual(['! oops']);
});

test('wrote counts agent annotations during the run only', async () => {
  const { session, runner } = await setup(node('setTimeout(()=>{},700)'));
  runner.run({ test: true });
  const desc = { kind: 'description' as const, target: TWO, text: 'Calls `two` helper.', citations: [{ node: TWO }] };
  const a = await session.write(desc, 'agent');
  expect(a.ok).toBe(true);
  const b = await session.write({ ...desc, target: 'sym:f1.py#one:function', citations: [{ node: 'sym:f1.py#one:function' }], text: 'Calls `one` helper.' }, 'reviewer');
  expect(b.ok).toBe(true);
  await finished(runner, 1);
  expect(runner.state().last?.wrote).toBe(1);
});

test('accepting an existing agent annotation during a run does not raise wrote', async () => {
  const { session, runner } = await setup(node('setTimeout(()=>{},700)'));
  const old = await session.write({ kind: 'description', target: TWO, text: 'Calls `two` helper.', citations: [{ node: TWO }] }, 'agent');
  expect(old.ok).toBe(true);
  const id = (old as { ok: true; annotation: { id: number } }).annotation.id;
  runner.run({ test: true });
  session.review(id, 'accepted');
  await finished(runner, 1);
  expect(runner.state().last?.wrote).toBe(0);
});

test('queue: describe requests merge their ids', async () => {
  const { runner } = await setup(node('setInterval(()=>{},1000)'));
  runner.run({ test: true });
  runner.run({ describe: ['sym:a'] });
  runner.run({ describe: ['sym:b', 'sym:a'] });
  expect(runner.state().queued).toEqual([{ describe: ['sym:a', 'sym:b'] }]);
});
