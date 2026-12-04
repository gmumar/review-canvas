import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { ensurePrivateDir, reviewCanvasHome } from '../store/location.ts';
import { DEFAULT_COMMAND, parseCommand } from './command.ts';

/**
 * Per-user agent settings, from agent.json in the review-canvas home. Only the user edits this file: no API writes it.
 * `env` names extra environment variables the agent may see (say AWS_PROFILE for Bedrock), on top of the built-in list.
 */
export interface AgentSettings { command: string; env?: string[] }

export const agentSettingsPath = (): string => join(reviewCanvasHome(), 'agent.json');

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export async function loadAgentSettings(): Promise<AgentSettings> {
  let data: unknown;
  try {
    data = JSON.parse(await fs.readFile(agentSettingsPath(), 'utf8'));
  } catch { return { command: DEFAULT_COMMAND }; } // missing or invalid: use the default
  const d = data as { command?: unknown; env?: unknown } | null;
  const env = Array.isArray(d?.env) ? d.env.filter((n): n is string => typeof n === 'string' && ENV_NAME.test(n)) : undefined;
  let command = DEFAULT_COMMAND;
  if (typeof d?.command === 'string') {
    try { parseCommand(d.command); command = d.command; } catch { /* invalid: use the default */ }
  }
  return env === undefined ? { command } : { command, env };
}

export async function saveAgentSettings(s: AgentSettings): Promise<void> {
  parseCommand(s.command);
  const file = agentSettingsPath();
  await ensurePrivateDir(reviewCanvasHome());
  await fs.writeFile(file, JSON.stringify(s.env === undefined ? { command: s.command } : s), { mode: 0o600 });
  await fs.chmod(file, 0o600);
}
