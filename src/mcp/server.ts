import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReviewSession } from '../session/session.ts';
import { registerReadTools } from './read-tools.ts';

export { capList, jsonResult } from './format.ts';

/** Registers the read tools; write tools and prompts are added in Task 6. */
export function createMcpServer(s: ReviewSession): McpServer {
  const server = new McpServer({ name: 'review-canvas', version: '0.0.0' });
  registerReadTools(server, s);
  return server;
}
