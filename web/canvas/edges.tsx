import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import type { FlowEdge } from './elements.ts';

/** Trust-styled edge (§5.1): certain solid, likely dashed, ai dotted with an "AI" badge. */
function TrustEdge(p: EdgeProps<FlowEdge>) {
  const [path, lx, ly] = getBezierPath(p);
  const { edge, badge, dasharray } = p.data!;
  const text = [badge, edge.label, edge.count > 1 ? `×${edge.count}` : ''].filter(Boolean).join(' ');
  return (<>
    <BaseEdge id={p.id} path={path} style={{ ...p.style, stroke: 'var(--muted)', strokeWidth: 1.5, ...(dasharray ? { strokeDasharray: dasharray } : {}) }} />
    {text !== '' && (
      <EdgeLabelRenderer>
        <div className={`rc-edge-label${badge ? ' rc-ai' : ''}`} style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, opacity: p.style?.opacity }}>{text}</div>
      </EdgeLabelRenderer>
    )}
  </>);
}

export const edgeTypes = { trust: TrustEdge };
