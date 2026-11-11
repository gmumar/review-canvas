import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { reviewCanvasHome } from '../store/location.ts';
import { DEFAULT_COMMAND, parseCommand } from './command.ts';

export interface AgentSettings { command: string }

const settingsFile = (): string => join(reviewCanvasHome(), 'agent.json');

export async function loadAgentSettings(): Promise<AgentSettings> {
  try {
    const data: unknown = JSON.parse(await fs.readFile(settingsFile(), 'utf8'));
    const command = (data as { command?: unknown } | null)?.command;
    if (typeof command === 'string') {
      parseCommand(command);
      return { command };
    }
  } catch { /* missing or invalid: use the default */ }
  return { command: DEFAULT_COMMAND };
}

export async function saveAgentSettings(s: AgentSettings): Promise<void> {
  parseCommand(s.command);
  const file = settingsFile();
  await fs.mkdir(reviewCanvasHome(), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ command: s.command }), { mode: 0o600 });
  await fs.chmod(file, 0o600);
}
