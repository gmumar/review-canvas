import type { Card } from '../api.ts';

/** What a card or a lit id stands for: a kind and the path it sits at ('' with kind area or files = the loose top-level files). */
interface Place { kind: string; path: string }

const KIND_OF_PREFIX: Record<string, string> = { sym: 'symbol', file: 'file', area: 'area', dir: 'dir', files: 'files' };

/** '<kind>:<path>[#name:kind]' → its place; null for ids that are not about a place (`more:`, `flow:`, …). */
function placeOf(id: string): Place | null {
  const colon = id.indexOf(':');
  const kind = KIND_OF_PREFIX[id.slice(0, colon)];
  if (kind === undefined) return null;
  const rest = id.slice(colon + 1);
  const hash = rest.indexOf('#');
  const path = (hash < 0 ? rest : rest.slice(0, hash)).replace(/\/$/, '');
  return { kind, path: path === '.' ? '' : path };
}

/** `child` lies inside `parent`. The top-level scope ('' area or files) holds only the loose files and functions at the top. */
function inside(child: Place, parent: Place): boolean {
  if (parent.path === '' && (parent.kind === 'area' || parent.kind === 'files')) {
    return child.path === '' ? child.kind === parent.kind : (child.kind === 'file' || child.kind === 'symbol') && !child.path.includes('/');
  }
  return child.path === parent.path || child.path.startsWith(`${parent.path}/`);
}

/**
 * A card is lit when its id is lit, or it sits inside a lit item, or a lit item sits inside it
 * (by path, so a step that lights `area:backend` also lights the files of backend once you drill in).
 * The `more` card never fades.
 */
export function cardLit(card: Card, lit: Set<string> | null): boolean {
  if (lit === null || card.kind === 'more') return true;
  if (lit.has(card.id)) return true;
  if (card.path === undefined) return false;
  const mine: Place = { kind: card.kind, path: card.path };
  for (const id of lit) {
    const other = placeOf(id);
    if (other !== null && (inside(other, mine) || inside(mine, other))) return true;
  }
  return false;
}
