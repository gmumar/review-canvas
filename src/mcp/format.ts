export type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export function jsonResult(value: unknown): { content: { type: 'text'; text: string }[] } {
  return { content: [{ type: 'text', text: JSON.stringify(value ?? null) }] };
}

export function errorResult(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

export const notFound = (id: string): ToolResult => errorResult(`not found: ${id}`);

export function capList<T>(items: T[], limit: number): { items: T[]; truncated: boolean } {
  return { items: items.slice(0, limit), truncated: items.length > limit };
}
