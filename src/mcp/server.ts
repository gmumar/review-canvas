import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReviewSession } from '../session/session.ts';
import { registerPrompts } from './prompts.ts';
import { registerReadTools } from './read-tools.ts';
import { registerWriteTools } from './write-tools.ts';

export { capList, jsonResult } from './format.ts';

/** Registers the read tools, the grounded write tools and the review prompts. */
export function createMcpServer(s: ReviewSession): McpServer {
  const server = new McpServer({ name: 'review-canvas', version: '0.0.0' });
  registerReadTools(server, s);
  registerWriteTools(server, s);
  registerPrompts(server);
  return server;
}
