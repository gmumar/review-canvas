import { memo, useMemo, useState } from 'react';
import { Background, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Card, CardsScreen, ScreenLink } from '../api.ts';
import { CARD_W, cardHeight, type CardsLayout } from './cards-layout.ts';

export interface CardsViewProps {
  screen: CardsScreen;
  layout: CardsLayout;
  /** Items to light (others fade), or null for none. */
  lit: Set<string> | null;
  onOpen: (id: string) => void;
  onStub: (to: string) => void;
}

const FADED = 0.38;
const PR_COLOURS = 4;
const STUB_GAP = 72;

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

const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;
const EDGE_WORD: Record<ScreenLink['kind'], string> = { calls: 'call', references: 'reference', imports: 'import' };

/** A card is lit when its id is lit, or a lit item lives inside the path the card stands for. */
export function cardLit(card: Card, lit: Set<string> | null): boolean {
  if (lit === null) return true;
  if (lit.has(card.id)) return true;
  const base = card.path?.replace(/\/$/, '');
  if (base === undefined || base === '' || card.kind === 'more') return false;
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
        <span className="cd-label">{card.label}</span>
      </span>
      {card.desc !== undefined && <span className="cd-desc">{card.desc.text}</span>}
      <span className="cd-pills">
        {card.steps > 0 && <span className="pill pill-steps">{plural(card.steps, 'step')}</span>}
        {card.layers.map((l) => <span key={l} className="pill" style={{ background: `var(--pr-${(l % PR_COLOURS) + 1}-bg)`, color: `var(--pr-${(l % PR_COLOURS) + 1}-fg)` }}>PR {l + 1}</span>)}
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

interface StubData extends Record<string, unknown> { label: string; count: number; to: string; onStub: (to: string) => void }
function StubNodeImpl({ data }: NodeProps<Node<StubData>>) {
  return <button className="stub nodrag nopan" onClick={() => data.onStub(data.to)}>→ {data.label} ({data.count})</button>;
}
const nodeTypes = { card: memo(CardNodeImpl), stub: memo(StubNodeImpl) };

export function CardsView({ screen, layout, lit, onOpen, onStub }: CardsViewProps) {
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
    const perFrom = new Map<string, number>();
    screen.stubs.forEach((s, i) => {
      const from = layout.pos.get(s.from);
      const n = perFrom.get(s.from) ?? 0;
      perFrom.set(s.from, n + 1);
      const y = from ? from.y + from.h / 2 - 16 + n * 40 : i * 44;
      nodes.push({
        id: `stub:${i}`, type: 'stub', position: { x: layout.width + STUB_GAP, y },
        data: { label: s.label, count: s.count, to: s.to, onStub } satisfies StubData, focusable: false,
      } as Node);
    });
    const ids = new Set(screen.cards.map((c) => c.id));
    const edges: Edge[] = screen.links.filter((l) => ids.has(l.src) && ids.has(l.dst)).map((l) => ({
      id: `${l.src}->${l.dst}:${l.kind}`, source: l.src, target: l.dst, label: plural(l.count, EDGE_WORD[l.kind]),
      style: { stroke: 'var(--edge)', strokeWidth: 2, ...(l.trust === 'ai' ? { strokeDasharray: '6 5' } : {}) },
      markerEnd: { type: MarkerType.ArrowClosed, color: '#4B5370', width: 14, height: 14 },
      labelStyle: { fill: 'var(--muted)', fontSize: 11, fontWeight: 500 },
      labelBgStyle: { fill: 'var(--panel)' }, labelBgPadding: [6, 3] as [number, number],
    }));
    return { nodes, edges };
  }, [screen, layout, lit, onOpen, onStub]);

  const { headline } = screen;
  const root = screen.at === 'root';
  const eyebrow = root ? 'Overview' : (screen.crumbs[screen.crumbs.length - 1]?.label ?? screen.at);
  return (
    <div className="cards-screen">
      <div className="headline">
        <div className="eyebrow">{eyebrow}</div>
        {headline.title !== null && <h1>{headline.title}</h1>}
        <p>{headline.text}</p>
      </div>
      <div className="cards-canvas">
        <ReactFlow key={`${screen.at}|${screen.page.index}`} nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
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
