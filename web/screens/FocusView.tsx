import type { Card, FocusScreen } from '../api.ts';
import type { Part } from '../../src/view/screen.ts';
import { pathOfSymbol } from '../flow/flow-state.ts';
import { currentPart } from './focus-step.ts';
import { compactPrs } from './pills.ts';

export interface FocusViewProps {
  screen: FocusScreen;
  /** Items to light, or null for none. Siblings outside it fade; the callers and callees never do. */
  lit: Set<string> | null;
  onOpen: (id: string) => void;
  onPart: (part: Part, number: number) => void;
  /** Opens the detail drawer for the whole function. */
  onDetails: () => void;
  onTrace: (dir: 'forward' | 'backward') => void;
  /** The step the step bar is on, so the part it covers can be marked. */
  stepId?: string | null;
}

const FADED = 0.38;
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The step a part belongs to: the digits of its `n` (`3b` is step 3). */
const stepOf = (p: Part): string | null => /^\d+/.exec(p.n)?.[0] ?? null;

const Arrow = () => (
  <div className="fc-arrow" aria-hidden="true"><div className="fc-arrow-line" /><svg width="8" height="10" viewBox="0 0 8 10" fill="currentColor"><path d="M0 0 8 5 0 10z" /></svg></div>
);

/** `path · changed in PR 2`, `path · unchanged` or `path · link inferred by AI`. */
function sub(card: Card, ai: boolean): string {
  const file = card.path ?? pathOfSymbol(card.id);
  if (ai) return `${file} · link inferred by AI`;
  if (card.tone !== 'changed') return `${file} · unchanged`;
  const prs = compactPrs(card.layers).map((p) => p.text);
  return prs.length > 0 ? `${file} · changed in ${prs.join(', ')}` : `${file} · changed`;
}

function Column({ title, cards, more, ai, onOpen }: { title: string; cards: Card[]; more: number; ai: Set<string>; onOpen: (id: string) => void }) {
  return (
    <div className="fc-col">
      <h2 className="fc-h">{title}</h2>
      {cards.length === 0 && <span className="fc-none">None</span>}
      {cards.map((c) => (
        <button key={c.id} className={`fc-card${ai.has(c.id) ? ' ai' : ''}`} onClick={() => onOpen(c.id)}>
          <span className="fc-name">{c.label}</span>
          <span className="fc-sub">{sub(c, ai.has(c.id))}</span>
        </button>
      ))}
      {more > 0 && <span className="fc-more">+{more} more</span>}
    </div>
  );
}

export function FocusView({ screen, lit, onOpen, onPart, onDetails, onTrace, stepId = null }: FocusViewProps) {
  const { focus } = screen;
  // A neighbour is "inferred by AI" when its only link to the focus is an AI one.
  const aiOnly = new Set<string>();
  const solid = new Set<string>();
  for (const l of screen.links) {
    const other = l.src === focus.id ? l.dst : l.dst === focus.id ? l.src : null;
    if (other !== null) (l.trust === 'ai' ? aiOnly : solid).add(other);
  }
  const ai = new Set([...aiOnly].filter((id) => !solid.has(id)));
  const file = focus.path ?? pathOfSymbol(focus.id);
  // A symbol with no step has one placeholder part with no number: there is nothing to read in parts.
  const parts = focus.parts.length === 1 && focus.parts[0]!.n === '' ? [] : focus.parts;
  const now = currentPart(parts, stepId);
  return (
    <section className="fc" aria-label={`Inside ${focus.label}`}>
      {screen.headline.text !== '' && <p className="fc-headline">{screen.headline.title !== null && <strong>{screen.headline.title}: </strong>}{screen.headline.text}</p>}
      <div className="fc-row">
        <Column title="Called by" cards={screen.callers} more={screen.moreCallers} ai={ai} onOpen={onOpen} />
        <Arrow />
        <div className="fc-focus">
          <div className="fc-focus-head">
            <span className="fc-focus-name">{focus.label}</span>
            {(focus.plus !== undefined || focus.minus !== undefined) && (
              <span className="fc-delta"><span className="fc-plus">+{focus.plus ?? 0}</span> <span className="fc-minus">−{focus.minus ?? 0}</span></span>
            )}
          </div>
          <div className="fc-file">{file}</div>
          {focus.desc !== undefined && <div className="fc-desc">{focus.desc.text}</div>}
          {parts.length > 0 && <>
            <h2 className="fc-h">Read it in {plural(parts.length, 'part')}</h2>
            <div className="fc-parts">
              {parts.map((p, i) => (
                <button key={p.n} className={`fc-part${i === now ? ' current' : ''}`} aria-current={i === now ? 'step' : undefined} onClick={() => onPart(p, i + 1)}>
                  <span className="fc-part-n">{i + 1}</span>
                  <span className="fc-part-t">{p.title ?? `Part ${i + 1}`}{stepOf(p) !== null && <span className="fc-part-step">step {stepOf(p)}</span>}</span>
                  {i === now && <span className="fc-part-now">this step</span>}
                  <span className="fc-part-l">{plural(p.lines, 'line')}</span>
                </button>
              ))}
            </div>
          </>}
          <div className="fc-trace">
            <button className="fc-details" onClick={onDetails}>Details</button>
            <button onClick={() => onTrace('forward')} aria-label="Trace → forward">Trace →</button>
            <button onClick={() => onTrace('backward')} aria-label="← Trace backward">← Trace</button>
          </div>
        </div>
        <Arrow />
        <Column title="Calls" cards={screen.callees} more={screen.moreCallees} ai={ai} onOpen={onOpen} />
      </div>
      {screen.siblings.length > 0 && (
        <div className="fc-also">
          <h2 className="fc-h">Also in {file.slice(file.lastIndexOf('/') + 1)}</h2>
          <div className="fc-sibs">
            {screen.siblings.map((c) => <button key={c.id} className="fc-sib" style={{ opacity: lit === null || lit.has(c.id) ? 1 : FADED }} onClick={() => onOpen(c.id)}>{c.label}</button>)}
            {screen.moreSiblings > 0 && <span className="fc-more">+{screen.moreSiblings} more</span>}
          </div>
        </div>
      )}
    </section>
  );
}
