import { parseRich, type Span } from './rich.ts';

function Spans({ spans }: { spans: Span[] }) {
  return <>{spans.map((s, i) => (s.t === 'code' ? <code key={i}>{s.v}</code> : s.t === 'bold' ? <strong key={i}>{s.v}</strong> : s.v))}</>;
}

/** Agent text with paragraphs, lists, `code` and **bold**, rendered as React text only. */
export function RichText({ text }: { text: string }) {
  return (
    <div className="rich">
      {parseRich(text).map((b, i) => (b.kind === 'p'
        ? <p key={i}><Spans spans={b.spans} /></p>
        : <ul key={i}>{b.items.map((it, j) => <li key={j}><Spans spans={it} /></li>)}</ul>))}
    </div>
  );
}
