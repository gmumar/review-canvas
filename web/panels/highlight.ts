import hljs from 'highlight.js/lib/core';
import python from 'highlight.js/lib/languages/python';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import java from 'highlight.js/lib/languages/java';
import c from 'highlight.js/lib/languages/c';

const LANGS = { python, javascript, typescript, go, rust, java, c };
for (const [name, def] of Object.entries(LANGS)) hljs.registerLanguage(name, def);

// Same extension map as src/lang/registry.ts (tsx/jsx use their base language's grammar).
const BY_EXT: Record<string, string> = {
  '.py': 'python', '.pyi': 'python',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescript',
  '.go': 'go', '.rs': 'rust', '.java': 'java', '.c': 'c', '.h': 'c',
};

export function languageFor(path: string): string | null {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot < 0 ? null : (BY_EXT[base.slice(dot).toLowerCase()] ?? null);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

/**
 * HTML for one source line. highlight.js escapes the source itself; any failure or an
 * unregistered language falls back to plain escaping, so the result is never raw source.
 */
export function highlightLine(text: string, lang: string | null): string {
  if (lang === null || !Object.hasOwn(LANGS, lang)) return escapeHtml(text);
  try {
    return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(text);
  }
}

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** The plain name a symbol id is called by in code: `sym:a.ts#Cls.run:method~2` → `run`. */
export function callName(id: string): string | null {
  const m = /#(.+):[a-z]+(?:~\d+)?$/.exec(id);
  if (m === null) return null;
  const last = m[1]!.split(/\.|::/).pop()!;
  return IDENT.test(last) ? last : null;
}

/**
 * Wraps each use of a name in `names` (name → index) in highlighted code HTML with a `.code-link` span carrying
 * `data-hop` = its index. Only text outside tags is touched, never comments or strings, and HTML entities are left whole.
 */
export function linkCalls(html: string, names: Map<string, number>): string {
  if (names.size === 0) return html;
  const skip: boolean[] = []; // one entry per open span: is it a comment or a string?
  return html.replace(/<\/?[^>]*>|[^<]+/g, (part) => {
    if (part.startsWith('</')) { skip.pop(); return part; }
    if (part.startsWith('<')) { skip.push(/hljs-(comment|string|regexp|doctag)/.test(part)); return part; }
    if (skip.includes(true)) return part;
    return part.replace(/&[#\w]+;|[A-Za-z_$][\w$]*/g, (w) => {
      const i = w.startsWith('&') ? undefined : names.get(w);
      return i === undefined ? w : `<span class="code-link" role="link" tabindex="0" data-hop="${i}">${w}</span>`;
    });
  });
}
