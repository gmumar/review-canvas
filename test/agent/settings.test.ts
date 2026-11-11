import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { DEFAULT_COMMAND } from '../../src/agent/command.ts';
import { loadAgentSettings, saveAgentSettings } from '../../src/agent/settings.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-agent-'));
  process.env.REVIEW_CANVAS_HOME = path.join(tmp, 'home');
});
afterEach(async () => {
  delete process.env.REVIEW_CANVAS_HOME;
  await fs.rm(tmp, { recursive: true, force: true });
});
const file = () => path.join(process.env.REVIEW_CANVAS_HOME!, 'agent.json');

test('missing file gives the default', async () => {
  expect(await loadAgentSettings()).toEqual({ command: DEFAULT_COMMAND });
});
test('save then load round-trips with mode 0600', async () => {
  await saveAgentSettings({ command: 'my-agent {prompt}' });
  expect(await loadAgentSettings()).toEqual({ command: 'my-agent {prompt}' });
  expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
});
test('invalid contents give the default', async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  for (const body of ['{"command": 5}', 'not json', '{"command": "a \'b"}']) {
    await fs.writeFile(file(), body);
    expect(await loadAgentSettings()).toEqual({ command: DEFAULT_COMMAND });
  }
});
test('invalid command is rejected and nothing is written', async () => {
  await expect(saveAgentSettings({ command: "a 'b" })).rejects.toThrow('unclosed quote');
  await expect(fs.stat(file())).rejects.toThrow();
});
