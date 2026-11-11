import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const RULES = 'Cite every node you mention; backtick code names; never guess. If a write is rejected, read the reason and retry.';

const userText = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] });

export function registerPrompts(server: McpServer): void {
  server.registerPrompt('prep_stack_for_review', { description: 'Title steps and groups, describe changes and link them to the spec.' }, () => userText([
    'Prepare this stack for review. Call the tools in this order:',
    '1. get_stack',
    '2. list_pending',
    '3. Steps are told as stories: each story follows one entry point through its calls, and each step has a plain `text` saying how it is reached. For each step, take its items from get_change_groups (get_stack gives only counts), call get_source on them, then set_step_title with a title that carries the story on ("Then `save` checks the quota before writing"): say what this step does and why, in the story\'s order. Use `after` for what the reader now knows.',
    '4. name_change_group for each group (keys from get_change_groups).',
    '5. set_description for each pending description.',
    '6. propose_spec_link for each change that has no spec link.',
    RULES,
  ].join('\n')));

  server.registerPrompt('fill_in_the_gaps', { description: 'Handle everything list_pending reports.' }, () => userText([
    'Fill in what is missing. Call list_pending, then handle each list:',
    '- descriptions: get_source, then set_description.',
    '- gaps: trace_flow to see the gap, get_source, then propose_gap_link.',
    '- questions: each has an id, target and text; get_node/get_source on the target, then answer_question.',
    '- unlinked: spec items or changes with no link; propose_spec_link.',
    '- groups: untitled groups; get_change_groups, then name_change_group.',
    '- steps: untitled steps; get_change_groups, then set_step_title.',
    RULES,
  ].join('\n')));

  server.registerPrompt('answer_my_review_questions', { description: 'Answer the reviewer\'s open questions.' }, () => userText([
    'Answer my review questions. Call list_pending and read its questions list: each has an id, a target and the question text. For each question:',
    '1. get_node and get_source for its target.',
    '2. answer_question with the question id.',
    RULES,
  ].join('\n')));
}
