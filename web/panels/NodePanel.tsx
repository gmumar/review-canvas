import { useCallback, useEffect, useRef, useState } from 'react';
import { describeProgress, questionProgress } from '../agent/progress.ts';
import { RichText } from '../text/RichText.tsx';
import { getNode, postAgentDescribe, postQuestion, type AgentState, type NodeDto } from '../api.ts';
import { subscribe } from '../events.ts';
import { DiffView } from './DiffView.tsx';
import type { Hop } from './trace-choice.ts';

const AiBadge = () => <span className="rc-badge" title="Written by an AI agent">AI</span>;

const RELOAD_MS = 300;

export interface NodePanelProps {
  id: string;
  /** Shows only the diff lines of this part (head line numbers). */
  range?: { startLine: number; endLine: number };
  /** Position of a step (by key) in the current step list, or -1 when it is not in view. */
  stepIndex?: (key: string) => number;
  /** Jumps to a step by its position. */
  onStep?: (index: number) => void;
  onLoaded?(node: NodeDto): void;
  /** Functions this one calls: their names in the code are links to them. */
  links?: Hop[];
  onJump?: (h: Hop) => void;
  onHoverHop?: (h: Hop | null) => void;
  /** Light these ids on the canvas (the blast radius). */
  onLight?: (ids: string[]) => void;
  /** The agent's live state, to show which questions it is answering. */
  agent?: AgentState | null;
}

function QuestionWait({ progress }: { progress: 'answering' | 'queued' | null }) {
  if (progress === 'answering') return <div className="rc-wait" role="status"><span className="spinner" aria-hidden="true" />Agent is answering…</div>;
  if (progress === 'queued') return <div className="rc-wait" role="status"><span className="spinner idle" aria-hidden="true" />Queued for the agent…</div>;
  return <div className="rc-missing">awaiting answer</div>;
}

/** The detail drawer's content: description, risks, the diff, questions, and the ask input. */
function DescribeAsk({ progress, error, onAsk }: { progress: 'working' | 'queued' | null; error: string | null; onAsk: () => void }) {
  if (progress === 'working') return <span className="rc-wait" role="status"><span className="spinner" aria-hidden="true" />Agent is describing this…</span>;
  if (progress === 'queued') return <span className="rc-wait" role="status"><span className="spinner idle" aria-hidden="true" />Queued for the agent…</span>;
  return (
    <span className="np-nodesc">No description yet.<button className="rc-link np-ask" onClick={onAsk}>Ask the agent</button>
      {error !== null && <span className="ag-fail" role="alert"> {error}</span>}
    </span>
  );
}

export function NodePanel({ id, range, stepIndex, onStep, onLoaded, links, onJump, onHoverHop, onLight, agent = null }: NodePanelProps) {
  const [node, setNode] = useState<NodeDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  const [askError, setAskError] = useState<string | null>(null);
  const [descError, setDescError] = useState<string | null>(null);
  useEffect(() => { setDescError(null); }, [id]);
  const latest = useRef(0);

  // Only the most recent request may update state, so a slow reply for a previous node is dropped.
  const load = useCallback(() => {
    const seq = ++latest.current;
    return getNode(id).then(
      (n) => { if (seq === latest.current) { setNode(n); setError(null); onLoaded?.(n); } },
      (e: unknown) => { if (seq === latest.current) setError(e instanceof Error ? e.message : String(e)); },
    );
  }, [id]);

  useEffect(() => { setNode(null); setText(''); setAskError(null); void load(); }, [load]);
  // Bursts of events reload once, 300 ms after the last.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribe((e) => {
      if (e.event !== 'annotation' && e.event !== 'question') return;
      clearTimeout(timer);
      timer = setTimeout(() => { void load(); }, RELOAD_MS);
    });
    return () => { off(); clearTimeout(timer); };
  }, [load]);

  const ask = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true); setAskError(null);
    try { await postQuestion(id, t); setText(''); await load(); } catch (e) { setAskError(e instanceof Error ? e.message : String(e)); } finally { setSending(false); }
  };

  const askDescribe = async () => {
    setDescError(null);
    try { await postAgentDescribe([id]); } catch (e) { setDescError(e instanceof Error ? e.message : String(e)); }
  };

  if (error !== null) return <div className="error" role="alert">{error}</div>;
  if (node === null) return <div className="placeholder">Loading…</div>;

  const f = node.facts;
  const where = f.path ? (f.startLine ? `${f.path}:${f.startLine}-${f.endLine ?? f.startLine}` : f.path) : node.id;
  const desc = node.descriptions[0];
  const hasDiff = node.id.startsWith('sym:') ? f.kind !== 'area' : node.id.startsWith('file:') || node.id.startsWith('rest:');
  const isRest = node.id.startsWith('rest:');
  return (
    <div className="np">
      <div className="np-scroll">
        {!isRest && <div className="np-desc">
          {desc ? (
            <><AiBadge /><span>{desc.text}{desc.stale && <span className="rc-stale"> (stale)</span>}</span></>
          ) : <DescribeAsk progress={describeProgress(agent, node.id)} error={descError} onAsk={() => { void askDescribe(); }} />}
        </div>}
        <div className="rc-meta np-meta">{f.kind} · {where}{node.at === 'base' ? ' · removed (base)' : ''}</div>

        {hasDiff && <div className="np-diff"><DiffView key={node.id} id={node.id} {...(range ? { range } : {})} {...(links ? { links } : {})} {...(onJump ? { onJump } : {})} {...(onHoverHop ? { onHoverHop } : {})} /></div>}

        {node.risks.length > 0 && (
          <section><h3>Risks</h3>
            <div className="rc-chips">{node.risks.map((r, i) => <span key={i} className="rc-chip" title={r.detail}>{r.kind}</span>)}</div>
          </section>
        )}

        {node.blast.hits.length > 0 && (
          <section className="np-blast">
            <h3>May break <span className="rc-meta">· {node.blast.hits.length + node.blast.more} unchanged {node.blast.hits.length + node.blast.more === 1 ? 'caller' : 'callers'}</span>
              {onLight && <button className="rc-link np-blast-light" onClick={() => onLight([node.id, ...node.blast.hits.map((h) => h.id)])}>Light on canvas</button>}</h3>
            <p className="rc-meta">Code the stack did not touch that uses this, up to 3 calls away. Check it still works with the change.</p>
            <ul>{node.blast.hits.map((h) => {
              const label = h.name;
              return (
                <li key={h.id}>
                  {onJump ? <button className="rc-link" title={h.path} onClick={() => onJump({ id: h.id, label })} onMouseEnter={() => onHoverHop?.({ id: h.id, label })} onMouseLeave={() => onHoverHop?.(null)}>{label}</button> : label}
                  {h.trust !== 'certain' && <span className="rc-chip np-maybe" title="Linked by name only (for example x.save()), so it may not really call this">maybe</span>}
                  <span className="rc-meta"> · {h.path}{h.depth > 1 ? ` · ${h.depth} calls away` : ''}</span>
                </li>
              );
            })}</ul>
            {node.blast.more > 0 && <p className="rc-meta">+{node.blast.more} more</p>}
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

        {node.steps.length > 0 && <section><h3>Steps</h3><ul className="np-steps">{node.steps.map((st) => {
            const i = stepIndex?.(st.key) ?? -1;
            const label = st.title ?? f.name ?? node.id;
            return <li key={st.key}>{i >= 0 && onStep ? <button className="rc-link" onClick={() => onStep(i)}>Step {i + 1} · {label}</button> : label}</li>;
          })}</ul></section>}

        {node.questions.length > 0 && (
          <section>
            <h3>Questions</h3>
            {node.questions.map((q) => (
              <div key={q.id} className="rc-question">
                <div>Q: {q.text}</div>
                {q.answer ? <div className="np-answer"><AiBadge /><RichText text={q.answer.text} /></div> : <QuestionWait progress={questionProgress(agent, q.id)} />}
              </div>
            ))}
          </section>
        )}
      </div>
      {!isRest && <form className="np-ask" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        {askError !== null && <div className="error np-err" role="alert">Could not send question: {askError}</div>}
        <div className="np-ask-row">
          <input aria-label="Ask the agent" placeholder="Ask the agent about this…" value={text} onChange={(e) => setText(e.target.value)} />
          <button type="submit" disabled={sending || !text.trim()}>Ask</button>
        </div>
      </form>}
    </div>
  );
}
