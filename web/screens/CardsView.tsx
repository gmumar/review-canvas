import { memo, useMemo, useState } from 'react';
import { Background, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Card, CardsScreen } from '../api.ts';
import { CARD_W, cardHeight, pairLabel, pairLinks, plural, type CardsLayout } from './cards-layout.ts';
import { compactPrs } from './pills.ts';

export interface CardsViewProps {
  screen: CardsScreen;
  layout: CardsLayout;
  /** Items to light (others fade), or null for none. */
  lit: Set<string> | null;
  onOpen: (id: string) => void;
  onStub: (to: string) => void;
  /** Part of the ReactFlow key, so the view refits when the layers change. */
  layersKey?: string;
}

const FADED = 0.38;
const PR_COLOURS = 4;
const STUB_GAP = 72;
const STUB_H = 32;
const STUB_STEP = 44;

/** The label for a card or crumb; the top-level area has the id `area:.`. */
export const labelOf = (id: string, label: string): string => (id === 'area:.' ? 'root files' : label);

const Chevron = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" /></svg>
);
const Warn = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M6 1.5 11 10.5H1z" /><path d="M6 5v2.5" /></svg>
);

/** The `at` and next page of a `more:<at>:<nextPage>` id; `at` may itself contain colons. */
export function parseMore(id: string): { at: string; page: number } | null {
  if (!id.startsWith('more:')) return null;
  const i = id.lastIndexOf(':');
  const page = Number(id.slice(i + 1));
  return i > 5 && Number.isSafeInteger(page) && page >= 0 ? { at: id.slice(5, i), page } : null;
}

/** A card is lit when its id is lit, or a lit item lives inside the path the card stands for. */
export function cardLit(card: Card, lit: Set<string> | null): boolean {
  if (lit === null || card.kind === 'more') return true;
  if (lit.has(card.id)) return true;
  const base = card.path?.replace(/\/$/, '');
  if (base === undefined || base === '') return false;
  for (const id of lit) {
    const rest = id.replace(/^[a-z]+:/, '');
    const hash = rest.indexOf('#');
    const p = hash < 0 ? rest : rest.slice(0, hash);
    if (p === base || p.startsWith(`${base}/`)) return true;
  }
  return false;
}

function CardBody({ card }: { card: Card }) {
  if (card.kind === 'more') return <span className="cd-more">+{card.label}</span>;
  return (
    <>
      <span className="cd-head">
        <span className={`cd-dot${card.tone === 'changed' ? '' : ' off'}`} />
        <span className="cd-label">{labelOf(card.id, card.label)}</span>
      </span>
      {card.desc !== undefined && <span className="cd-desc">{card.desc.text}</span>}
      <span className="cd-pills">
        {card.steps > 0 && <span className="pill pill-steps">{plural(card.steps, 'step')}</span>}
        {compactPrs(card.layers).map((p, i) => <span key={p.text} className="pill" title={p.title} style={{ background: `var(--pr-${(i % PR_COLOURS) + 1}-bg)`, color: `var(--pr-${(i % PR_COLOURS) + 1}-fg)` }}>{p.text}</span>)}
      </span>
      {card.risk !== undefined && <span className="cd-risk"><Warn />{card.risk}</span>}
      {card.drill && <span className="cd-look">Look inside <Chevron /></span>}
    </>
  );
}

interface CardData extends Record<string, unknown> { card: Card; faded: boolean; onOpen: (id: string) => void }
function CardNodeImpl({ data }: NodeProps<Node<CardData>>) {
  const { card, faded, onOpen } = data;
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button className={`cd nodrag nopan${card.start ? ' is-start' : ''}${card.kind === 'more' ? ' more' : ''}`} style={{ opacity: faded ? FADED : 1 }} onClick={() => onOpen(card.id)}
        aria-label={card.kind === 'more' ? `${card.label}, show next page` : undefined}>
        <CardBody card={card} />
      </button>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}

interface StubData extends Record<string, unknown> { faded: boolean; label: string; count: number; to: string; onStub: (to: string) => void }
function StubNodeImpl({ data }: NodeProps<Node<StubData>>) {
  return <button className="stub nodrag nopan" style={{ opacity: data.faded ? FADED : 1 }} onClick={() => data.onStub(data.to)}>→ {data.label} ({data.count})</button>;
}
const nodeTypes = { card: memo(CardNodeImpl), stub: memo(StubNodeImpl) };

export function CardsView({ screen, layout, lit, onOpen, onStub, layersKey = '' }: CardsViewProps) {
  const [showUnchanged, setShowUnchanged] = useState(false);
  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = screen.cards.flatMap((card) => {
      const b = layout.pos.get(card.id);
      if (!b) return [];
      return [{
        id: card.id, type: 'card', position: { x: b.x, y: b.y }, width: CARD_W, height: cardHeight(card), focusable: false,
        data: { card, faded: !cardLit(card, lit), onOpen } satisfies CardData,
      } as Node];
    });
    const byId = new Map(screen.cards.map((c) => [c.id, c]));
    // Spread stubs evenly down the right edge, never closer than STUB_STEP.
    const n = screen.stubs.length;
    const span = Math.max(layout.height, n * STUB_STEP);
    screen.stubs.forEach((s, i) => {
      const src = byId.get(s.from);
      nodes.push({
        id: `stub:${i}`, type: 'stub', position: { x: layout.width + STUB_GAP, y: ((i + 0.5) * span) / n - STUB_H / 2 },
        data: { faded: src !== undefined && !cardLit(src, lit), label: s.label, count: s.count, to: s.to, onStub } satisfies StubData, focusable: false,
      } as Node);
    });
    const edges: Edge[] = pairLinks(screen.links, new Set(byId.keys())).map((l) => {
      const two = l.ab > 0 && l.ba > 0;
      const marker = { type: MarkerType.ArrowClosed, color: 'var(--edge)', width: 14, height: 14 };
      return {
        id: `${l.a}<->${l.b}`, source: l.a, target: l.b, label: pairLabel(l),
        style: { stroke: 'var(--edge)', strokeWidth: 2, ...(l.ai ? { strokeDasharray: '6 5' } : {}) },
        markerEnd: marker, ...(two ? { markerStart: marker } : {}),
        labelStyle: { fill: 'var(--muted)', fontSize: 11, fontWeight: 500 },
        labelBgStyle: { fill: 'var(--panel)' }, labelBgPadding: [6, 3] as [number, number],
      };
    });
    return { nodes, edges };
  }, [screen, layout, lit, onOpen, onStub]);

  const { headline } = screen;
  const root = screen.at === 'root';
  const eyebrow = root ? 'Overview' : labelOf(screen.at, screen.crumbs[screen.crumbs.length - 1]?.label ?? screen.at);
  return (
    <div className="cards-screen">
      <div className="headline">
        <div className="eyebrow">{eyebrow}</div>
        {headline.title !== null && <h1>{headline.title}</h1>}
        <p>{headline.text}</p>
      </div>
      <div className="cards-canvas">
        <ReactFlow key={`${screen.at}|${screen.page.index}|${layersKey}`} nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
          minZoom={0.1} maxZoom={1.5} panOnDrag zoomOnScroll nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} edgesFocusable={false}
          zoomOnDoubleClick={false} proOptions={{ hideAttribution: true }} colorMode="dark">
          <Background gap={28} size={1} color="#232838" />
        </ReactFlow>
      </div>
      {showUnchanged && screen.unchanged.length > 0 && (
        <div className="unchanged-row" aria-label="Unchanged">
          {screen.unchanged.map((c) => <div key={c.id} className="cd static" style={{ opacity: FADED }}><CardBody card={{ ...c, drill: false }} /></div>)}
        </div>
      )}
      <div className="cards-foot">
        {screen.unchanged.length > 0 && (
          <button className="chip-unchanged" aria-expanded={showUnchanged} onClick={() => setShowUnchanged((v) => !v)}>
            {showUnchanged ? 'Hide' : '+'} {screen.unchanged.length} unchanged
          </button>
        )}
        {screen.page.total > 1 && <span className="page-n">Page {screen.page.index + 1} of {screen.page.total}</span>}
        <span className="legend">
          <span><i className="lg-dot" />changed</span>
          <span><i className="lg-dot off" />unchanged</span>
          <span><i className="lg-dash" />AI-inferred link</span>
        </span>
      </div>
    </div>
  );
}
