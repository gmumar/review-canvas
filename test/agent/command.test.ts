import { expect, test } from 'vitest';
import { DEFAULT_COMMAND, fillCommand, hasPlaceholder, parseCommand } from '../../src/agent/command.ts';

test('splits plain words', () => {
  expect(parseCommand('claude -p {prompt}')).toEqual(['claude', '-p', '{prompt}']);
});
test('handles quotes and escapes', () => {
  expect(parseCommand(`a 'b c' "d \\"e\\"" f\\ g`)).toEqual(['a', 'b c', 'd "e"', 'f g']);
});
test('rejects empty and unclosed', () => {
  expect(() => parseCommand('  ')).toThrow('command is empty');
  expect(() => parseCommand("a 'b")).toThrow('unclosed quote');
  expect(() => parseCommand('a "b')).toThrow('unclosed quote');
});
test('fill keeps hostile values as one entry; unknown left as typed', () => {
  const prompt = 'it\'s $(rm -rf ~)\n`y`';
  expect(fillCommand(['x', '--p={prompt}', '{nope}'], { prompt })).toEqual(['x', `--p=${prompt}`, '{nope}']);
});
test('fill does not re-expand placeholders inside values', () => {
  expect(fillCommand(['{a}'], { a: '{b}', b: 'X' })).toEqual(['{b}']);
});
test('hasPlaceholder', () => {
  expect(hasPlaceholder(['a', '{prompt}'], 'prompt')).toBe(true);
  expect(hasPlaceholder(['a'], 'prompt')).toBe(false);
});

test('the default command loads only user settings', () => {
  expect(DEFAULT_COMMAND).toBe("claude -p {prompt} --mcp-config {mcp_config} --strict-mcp-config --tools '' --allowedTools mcp__review-canvas --setting-sources user");
  // `--tools ''` is one empty argument: every built-in tool is off.
  const argv = parseCommand(DEFAULT_COMMAND);
  expect(argv[argv.indexOf('--tools') + 1]).toBe('');
});
