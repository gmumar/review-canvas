import { useCallback, useEffect, useRef, useState } from 'react';
import { getNode, postQuestion, type NodeDto } from '../api.ts';
import { subscribe } from '../events.ts';
import { DiffView } from './DiffView.tsx';

const AiBadge = () => <span className="rc-badge" title="Written by an AI agent">AI</span>;

export function NodePanel({ id, onLoaded }: { id: string; onLoaded?(node: NodeDto): void }) {
  const [node, setNode] = useState<NodeDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  const [askError, setAskError] = useState<string | null>(null);
  const latest = useRef(0);

  // Only the most recent request may update state, so a slow reply for a previous node is dropped.
  const load = useCallback(() => {
    const seq = ++latest.current;
    return getNode(id).then(
      (n) => { if (seq === latest.current) { setNode(n); setError(null); onLoaded?.(n); } },
      (e: unknown) => { if (seq === latest.current) setError(e instanceof Error ? e.message : String(e)); },
    );
  }, [id]);

  useEffect(() => { setNode(null); setDiffOpen(false); setText(''); setAskError(null); void load(); }, [load]);
  useEffect(() => subscribe((e) => { if (e.event === 'annotation' || e.event === 'question') void load(); }), [load]);

  const ask = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true); setAskError(null);
    try { await postQuestion(id, t); setText(''); await load(); } catch (e) { setAskError(e instanceof Error ? e.message : String(e)); } finally { setSending(false); }
  };

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (node === null) return <div className="placeholder">Loading…</div>;

  const f = node.facts;
  const where = f.path ? (f.startLine ? `${f.path}:${f.startLine}-${f.endLine ?? f.startLine}` : f.path) : node.id;
  const desc = node.descriptions[0];
  return (
    <div className="rc-node-panel">
      <h2>{f.qualifiedName ?? f.name ?? node.id}</h2>
      <div className="rc-meta">{f.kind} · {where}</div>
      <div className="rc-meta">Tone: {node.tone}{node.at === 'base' ? ' · removed (base)' : ''}</div>

      <section>
        <h3>Description</h3>
        {desc ? (
          <p><AiBadge /> {desc.text}{desc.stale && <span className="rc-stale"> (stale)</span>}</p>
        ) : <p className="rc-missing">needs description</p>}
      </section>

      {node.risks.length > 0 && (
        <section><h3>Risks</h3>
          <div className="rc-chips">{node.risks.map((r, i) => <span key={i} className="rc-chip" title={r.detail}>{r.kind}</span>)}</div>
        </section>
      )}

      {node.testedBy.length > 0 && (
        <section><h3>Tested by <span className="rc-meta">(likely)</span></h3>
          <ul>{node.testedBy.map((t) => <li key={t}>{t}</li>)}</ul>
        </section>
      )}

      {node.spec.length > 0 && (
        <section><h3>Spec</h3>
          <ul>{node.spec.map((l, i) => <li key={i}>{l.item} {l.trust === 'ai' && <AiBadge />}</li>)}</ul>
        </section>
      )}

      {node.groups.length > 0 && <section><h3>Groups</h3><ul>{node.groups.map((g) => <li key={g.key}>{g.title ?? g.id}</li>)}</ul></section>}
      {node.steps.length > 0 && <section><h3>Steps</h3><ul>{node.steps.map((s) => <li key={s.key}>{s.title ?? s.id}</li>)}</ul></section>}

      <section>
        <h3>Questions</h3>
        {node.questions.map((q) => (
          <div key={q.id} className="rc-question">
            <div>Q: {q.text}</div>
            {q.answer ? <div><AiBadge /> {q.answer.text}</div> : <div className="rc-missing">awaiting answer</div>}
          </div>
        ))}
        <textarea aria-label="Ask the agent" placeholder="Ask the agent…" value={text} onChange={(e) => setText(e.target.value)} />
        {askError !== null && <div className="error" role="alert">Could not send question: {askError}</div>}
        <button disabled={sending || !text.trim()} onClick={() => void ask()}>Ask the agent</button>
      </section>

      {f.kind !== 'area' && f.kind !== 'file' && node.id.startsWith('sym:') && (
        <section>
          {diffOpen ? <DiffView id={node.id} /> : <button onClick={() => setDiffOpen(true)}>Open diff</button>}
        </section>
      )}
    </div>
  );
}
