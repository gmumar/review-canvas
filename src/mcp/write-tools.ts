import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import type { WriteRequest } from '../grounding/validate.ts';
import type { ReviewSession } from '../session/session.ts';
import { errorResult, jsonResult, type ToolResult } from './format.ts';
import { ANSWER_STYLE } from './prompts.ts';

const citation = z.object({
  node: z.string().optional().describe('a node id such as sym:... or file:...'),
  path: z.string().max(2000).optional(),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
});
const bounded = (min: number) => z.string().min(min).max(2000);
const citations = z.array(citation).describe('code the text is about; every node you mention must be cited');

const withPrefix = (prefix: string, key: string): string => (key.startsWith(prefix) ? key : `${prefix}${key}`);

export function registerWriteTools(server: McpServer, s: ReviewSession): void {
  const write = <S extends z.ZodRawShape>(
    name: string, description: string, shape: S,
    build: (args: z.infer<z.ZodObject<S>>) => WriteRequest,
    idOf: (args: z.infer<z.ZodObject<S>>) => string | number = () => '',
  ): void => {
    server.registerTool(name, { description, inputSchema: shape }, (async (args: z.infer<z.ZodObject<S>>): Promise<ToolResult> => {
      const req = build(args);
      const verdict = await s.write(req, 'agent');
      if (!verdict.ok) return errorResult(verdict.reason);
      return jsonResult({ ok: true, id: verdict.annotation?.id ?? idOf(args) });
    }) as never);
  };

  write('set_description', 'Describe a node (sym:, file:, dir:, area:). Cite the code it is about.', {
    target: z.string(), text: bounded(1), citations,
  }, ({ target, text, citations: c }) => ({ kind: 'description', target, text, citations: c }));

  write('set_edge_label', 'Label the edge between two nodes.', {
    src: z.string(), dst: z.string(), text: bounded(1), citations,
  }, ({ src, dst, text, citations: c }) => ({ kind: 'edge-label', target: `edge:${src}->${dst}`, text, citations: c }));

  write('propose_spec_link', 'Propose that a node implements or contradicts a spec item.', {
    item: z.string(), node: z.string(), relation: z.enum(['implements', 'contradicts']), reason: bounded(1), citations,
  }, ({ item, node, relation, reason, citations: c }) => ({
    kind: 'spec-link', target: node, text: reason, citations: c, link: { from: item, to: node }, data: { item, relation },
  }));

  write('propose_gap_link', 'Propose what a gap in a call path (a key from trace_flow) leads to.', {
    gap: z.string(), to: z.string(), evidence: bounded(1), citations,
  }, ({ gap, to, evidence, citations: c }) => ({
    kind: 'gap-link', target: gap, text: evidence, citations: c, link: { from: gap, to }, data: { to },
  }));

  write('answer_question', `Answer one of the reviewer's questions (numbers from list_pending.questions). ${ANSWER_STYLE}`, {
    question: z.number().int().positive(), text: bounded(1), citations,
  }, ({ question, text, citations: c }) => ({ kind: 'answer', target: `question:${question}`, text, citations: c }));

  write('narrate_path_step', 'Narrate one step of a path (a step key from get_stack).', {
    step: z.string(), text: bounded(1),
  }, ({ step, text }) => ({ kind: 'narration', target: withPrefix('step:', step), text, citations: [] }));

  write('name_change_group', 'Give a change group a short title (a group key from get_change_groups).', {
    group: z.string(), title: bounded(1),
  }, ({ group, title }) => ({ kind: 'group-title', target: withPrefix('group:', group), text: title, citations: [] }));

  write('set_step_title', 'Give a review step a title (a step key from get_stack). `after` says what it follows.', {
    step: z.string(), title: bounded(1), after: bounded(0).optional(),
  }, ({ step, title, after }) => ({
    kind: 'step-title', target: withPrefix('step:', step), text: title, citations: [], data: after === undefined ? {} : { after },
  }));

  write('propose_entry_point', 'Propose a symbol as an entry point of the change.', {
    id: z.string(), reason: bounded(1), citations,
  }, ({ id, reason, citations: c }) => ({ kind: 'entry-point', target: id, text: reason, citations: c }));
}
