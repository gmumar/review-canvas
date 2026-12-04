/**
 * `--tools ''` turns off every built-in tool (Bash, Read, Edit, WebFetch, ...), whatever the user's settings allow: the
 * agent can use only the review-canvas MCP tools. It runs in an empty folder, not the repo.
 */
export const DEFAULT_COMMAND =
  "claude -p {prompt} --mcp-config {mcp_config} --strict-mcp-config --tools '' --allowedTools mcp__review-canvas --setting-sources user";

/** Split a command template into argv. No shell is involved. */
export function parseCommand(template: string): string[] {
  const args: string[] = [];
  let cur = '';
  let inArg = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < template.length; i++) {
    const c = template[i]!;
    if (quote === "'") {
      if (c === "'") quote = null; else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && (template[i + 1] === '"' || template[i + 1] === '\\')) cur += template[++i];
      else cur += c;
    } else if (/\s/.test(c)) {
      if (inArg) { args.push(cur); cur = ''; inArg = false; }
    } else if (c === "'" || c === '"') {
      quote = c; inArg = true;
    } else if (c === '\\' && i + 1 < template.length) {
      cur += template[++i]; inArg = true;
    } else {
      cur += c; inArg = true;
    }
  }
  if (quote) throw new Error('unclosed quote');
  if (inArg) args.push(cur);
  if (args.length === 0) throw new Error('command is empty');
  return args;
}

/** Replace {name} in each entry. Unknown names stay as typed; values are not re-scanned. */
export function fillCommand(argv: string[], vars: Record<string, string>): string[] {
  return argv.map((a) =>
    a.replace(/\{(\w+)\}/g, (m, name: string) => (Object.hasOwn(vars, name) ? vars[name]! : m)));
}

export function hasPlaceholder(argv: string[], name: string): boolean {
  return argv.some((a) => a.includes(`{${name}}`));
}
