import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/** How an answer to a reviewer's question should be shaped; the canvas renders paragraphs, `- ` lists, `code` and **bold**. */
export const ANSWER_STYLE = 'Shape each answer: first a one-sentence direct answer; then, only if needed, a blank line and 2-5 short `- ` bullets (why it matters, edge cases, callers). Backtick every code name. Stay under 120 words.';

export const RULES = 'Cite every node you mention; backtick code names; never guess. If a write is rejected, read the reason and retry.';

/** Per-job instruction text, shared by the MCP prompts and the agent runner (src/agent/jobs.ts). */
export const STEP_TITLES_TEXT = 'Steps are told as stories: each story follows one entry point through its calls, and each step has a plain `text` saying how it is reached. For each step, take its items from get_change_groups (get_stack gives only counts), call get_source on them, then set_step_title with a title that carries the story on ("Then `save` checks the quota before writing"): say what this step does and why, in the story\'s order. Use `after` for what the reader now knows.';
export const GROUP_NAMES_TEXT = 'name_change_group for each group (keys from get_change_groups).';
export const DESCRIBE_TEXT = 'set_description for each pending description.';
export const DESCRIBE_ALL_TEXT = 'Describe the whole codebase: call list_pending with scope "all", get_source and set_description for each description it lists, then call it again until descriptions is empty.';
export const SPEC_LINK_TEXT = 'propose_spec_link for each change that has no spec link.';
export const GAP_TEXT = 'trace_flow to see the gap, get_source, then propose_gap_link.';
export const DESCRIBE_ONE_TEXT = 'get_source, then set_description.';

const userText = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] });

export function registerPrompts(server: McpServer): void {
  server.registerPrompt('prep_stack_for_review', { description: 'Title steps and groups, describe changes and link them to the spec.' }, () => userText([
    'Prepare this stack for review. Call the tools in this order:',
    '1. get_stack',
    '2. list_pending',
    `3. ${STEP_TITLES_TEXT}`,
    `4. ${GROUP_NAMES_TEXT}`,
    `5. ${DESCRIBE_TEXT}`,
    `6. ${SPEC_LINK_TEXT}`,
    RULES,
  ].join('\n')));

  server.registerPrompt('fill_in_the_gaps', { description: 'Handle everything list_pending reports.' }, () => userText([
    'Fill in what is missing. Call list_pending, then handle each list:',
    `- descriptions: ${DESCRIBE_ONE_TEXT}`,
    `- gaps: ${GAP_TEXT}`,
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
    ANSWER_STYLE,
    RULES,
  ].join('\n')));
}
