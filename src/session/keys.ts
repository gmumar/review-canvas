import { createHash } from 'node:crypto';
import type { Gap } from '../flow/trace.ts';

const digest = (ids: string[]): string => createHash('sha1').update([...ids].sort().join('\n')).digest('hex').slice(0, 12);

export function groupKey(itemIds: string[]): string {
  return `group:${digest(itemIds)}`;
}

export function stepKey(itemIds: string[], range?: { startLine: number; endLine: number }): string {
  return `step:${digest(itemIds)}${range ? `@${range.startLine}-${range.endLine}` : ''}`;
}

export function gapKey(gap: Gap): string {
  return `gap:${gap.at}|${gap.name}|${gap.line}`;
}
