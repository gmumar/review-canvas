import { createHash } from 'node:crypto';

export interface SpecItem { id: string; hash: string; kind: 'heading' | 'list' | 'task'; level: number; text: string; line: number; parent: string | null; done?: boolean }

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const LIST = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;
const TASK = /^\[( |x|X)\]\s+(.*)$/;

function textHash(text: string): string {
  const norm = text.toLowerCase().replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
  return createHash('sha1').update(norm).digest('hex').slice(0, 8);
}

function indentOf(ws: string): number {
  return ws.replace(/\t/g, '    ').length;
}

/** Line-based parse: headings and list items become items; fenced code is skipped. */
export function parseSpec(markdown: string): SpecItem[] {
  const lines = markdown.split(/\r?\n/);
  type Raw = { level: number; text: string; line: number } | { indent: number; text: string; line: number; done: boolean | null };
  const raws: Raw[] = [];
  let fence: string | null = null; // the opening fence; only the same character, at least as long, closes it
  lines.forEach((line, idx) => {
    const f = FENCE.exec(line);
    if (f) {
      if (fence === null) {
        if (!(f[1][0] === '`' && f[2].includes('`'))) fence = f[1]; // a backtick fence's info string has no backtick
      } else if (f[1][0] === fence[0] && f[1].length >= fence.length && f[2].trim() === '') fence = null;
      return;
    }
    if (fence !== null) return;
    const h = HEADING.exec(line);
    if (h) { raws.push({ level: h[1].length, text: h[2], line: idx + 1 }); return; }
    const l = LIST.exec(line);
    if (l) {
      const t = TASK.exec(l[2]);
      raws.push({ indent: indentOf(l[1]), text: t ? t[2] : l[2], line: idx + 1, done: t ? t[1] !== ' ' : null });
    }
  });

  const headingLevels = raws.filter((r): r is Extract<Raw, { level: number }> => 'level' in r);
  const hasTitle = headingLevels.length > 0 && headingLevels[0].level === 1 && headingLevels.filter((h) => h.level === 1).length === 1;
  const minLevel = Math.min(...headingLevels.map((h) => h.level), 6);

  const items: SpecItem[] = [];
  // heading stack: {level, id, children}
  const hstack: { level: number; id: string; children: number }[] = [];
  let top = 0;
  let current: { id: string | null; listCount: number } = { id: 'S0', listCount: 0 };
  let lstack: { indent: number; id: string; children: number }[] = [];

  for (const r of raws) {
    if ('level' in r) {
      lstack = [];
      let id: string; let parent: string | null;
      if (hasTitle && r === headingLevels[0]) {
        id = 'S0'; parent = null;
        hstack.push({ level: r.level, id, children: 0 });
      } else {
        while (hstack.length && hstack[hstack.length - 1].level >= r.level) hstack.pop();
        const p = hstack[hstack.length - 1];
        if (p) { p.children++; id = `${p.id === 'S0' ? 'S' : p.id + '.'}${p.children}`; parent = p.id; }
        else { top++; id = `S${top}`; parent = null; }
        hstack.push({ level: r.level, id, children: 0 });
      }
      items.push({ id, hash: textHash(r.text), kind: 'heading', level: r.level - minLevel + 1, text: r.text, line: r.line, parent });
      current = { id, listCount: 0 };
    } else {
      while (lstack.length && lstack[lstack.length - 1].indent >= r.indent) lstack.pop();
      const p = lstack[lstack.length - 1];
      let id: string; let parent: string | null;
      if (p) { p.children++; id = `${p.id}.${p.children}`; parent = p.id; }
      else {
        current.listCount++;
        id = `${current.id}:${current.listCount}`;
        parent = hasTitle || current.id !== 'S0' ? current.id : null;
      }
      lstack.push({ indent: r.indent, id, children: 0 });
      const item: SpecItem = { id, hash: textHash(r.text), kind: r.done === null ? 'list' : 'task', level: lstack.length, text: r.text, line: r.line, parent };
      if (r.done !== null) item.done = r.done;
      items.push(item);
    }
  }
  return items;
}
