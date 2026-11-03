import { Handle, Position, type NodeProps } from '@xyflow/react';
import { createContext, useContext } from 'react';
import type { FlowNode } from './elements.ts';

/** Canvas actions the node buttons call. */
export const CanvasActions = createContext<{ collapse(id: string): void; canCollapse(id: string): boolean }>({
  collapse: () => {}, canCollapse: () => false,
});

function Handles() {
  return (<>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </>);
}

function Body({ data, selected }: NodeProps<FlowNode>) {
  const { node, colour } = data;
  const { collapse, canCollapse } = useContext(CanvasActions);
  const compound = node.kind !== 'symbol' && node.expanded && node.childCount > 0;
  const needsDescription = node.kind === 'area' && (!node.description || node.description.stale);
  return (
    <div className={`rc-node rc-${node.kind} rc-${node.tone}${compound ? ' rc-compound' : ''}${selected ? ' rc-selected' : ''}`}
      title={node.description?.text ?? node.label}>
      {colour !== null && <span className="rc-band" style={{ background: colour }} aria-label="layer colour" />}
      <div className="rc-head">
        <span className="rc-label">{node.label}</span>
        {node.risks > 0 && <span className="rc-risk" role="img" aria-label={`${node.risks} risk signals`} title={`${node.risks} risk signals`} />}
        {node.changeKind !== undefined && <span className="rc-kind">{node.changeKind}</span>}
        {canCollapse(node.id) && <button className="rc-collapse nodrag" onClick={(e) => { e.stopPropagation(); collapse(node.id); }}>collapse</button>}
      </div>
      {node.kind === 'area' && (
        <div className={`rc-desc${needsDescription ? ' rc-missing' : ''}`}>
          {needsDescription ? 'needs description' : node.description!.text}
        </div>
      )}
      <Handles />
    </div>
  );
}

export const nodeTypes = { area: Body, file: Body, symbol: Body };
