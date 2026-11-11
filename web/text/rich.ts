/**
 * A tiny, safe subset of Markdown for agent text: paragraphs (blank-line separated), `- ` / `* ` lists,
 * `code` and **bold**. It only splits text into spans; the caller renders them as React text, never HTML.
 */
export type Span = { t: 'text' | 'code' | 'bold'; v: string };
export type Block = { kind: 'p'; spans: Span[] } | { kind: 'ul'; items: Span[][] };

const BULLET = /^\s*[-*]\s+/;

/** `code` and **bold** spans; an unclosed marker stays as literal text. Adjacent text spans are merged. */
export function parseSpans(line: string): Span[] {
  const out: Span[] = [];
  const push = (t: Span['t'], v: string): void => {
    const last = out[out.length - 1];
    if (t === 'text' && last?.t === 'text') last.v += v;
    else if (v !== '') out.push({ t, v });
  };
  let i = 0;
  while (i < line.length) {
    if (line[i] === '`') {
      const end = line.indexOf('`', i + 1);
      if (end > i + 1) { push('code', line.slice(i + 1, end)); i = end + 1; continue; }
    } else if (line.startsWith('**', i)) {
      const end = line.indexOf('**', i + 2);
      if (end > i + 2) { push('bold', line.slice(i + 2, end)); i = end + 2; continue; }
    }
    const next = [line.indexOf('`', i + 1), line.indexOf('**', i + 1)].filter((n) => n > i);
    const stop = next.length > 0 ? Math.min(...next) : line.length;
    push('text', line.slice(i, stop));
    i = stop;
  }
  return out;
}

export function parseRich(text: string): Block[] {
  const blocks: Block[] = [];
  for (const chunk of text.replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter((l) => l !== '');
    let para: string[] = [];
    let list: Span[][] = [];
    const flushPara = (): void => { if (para.length > 0) { blocks.push({ kind: 'p', spans: parseSpans(para.join(' ')) }); para = []; } };
    const flushList = (): void => { if (list.length > 0) { blocks.push({ kind: 'ul', items: list }); list = []; } };
    for (const l of lines) {
      if (BULLET.test(l)) { flushPara(); list.push(parseSpans(l.replace(BULLET, ''))); } else { flushList(); para.push(l); }
    }
    flushPara();
    flushList();
  }
  return blocks;
}
