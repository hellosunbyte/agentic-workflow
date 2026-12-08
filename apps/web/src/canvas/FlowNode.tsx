import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { Tone } from '@control-room/shared';
import {
  BriefGlyph,
  BranchIcon,
  CheckIcon,
  CloseIcon,
  FlagGlyph,
  FlaskGlyph,
  GithubGlyph,
  MergeGlyph,
  PersonGlyph,
  ReviewGlyph,
  RobotGlyph,
  SparkGlyph,
  Spinner,
} from '../components/icons';
import type { Badge, CanvasNode, Glyph } from './graph';

export type FlowNodeData = CanvasNode & { selected: boolean; onPick: (id: string) => void };
export type FlowNodeType = Node<FlowNodeData, 'cr'>;

/** Glyph tint per tone; the values are theme variables defined in styles.css. */
const GLYPH_COLOR: Record<Tone, string> = {
  working: 'var(--working-fg)',
  review: 'var(--review-fg)',
  attention: 'var(--attention-fg)',
  done: 'var(--done)',
  idle: 'var(--glyph)',
};

function GlyphIcon({ glyph, color, size }: { glyph: Glyph; color: string; size: number }) {
  const props = { color, size };
  switch (glyph) {
    case 'brief':
      return <BriefGlyph {...props} />;
    case 'robot':
      return <RobotGlyph {...props} />;
    case 'code':
      return <BranchIcon size={size} style={{ color }} />;
    case 'flask':
      return <FlaskGlyph {...props} />;
    case 'review':
      return <ReviewGlyph {...props} />;
    case 'merge':
      return <MergeGlyph {...props} />;
    case 'flag':
      return <FlagGlyph {...props} />;
    case 'person':
      return <PersonGlyph {...props} />;
    case 'spark':
      return <SparkGlyph {...props} />;
    case 'github':
      return <GithubGlyph {...props} />;
  }
}

function BadgeView({ badge }: { badge: Badge }) {
  switch (badge.kind) {
    case 'spinner':
      return (
        <span className="badge badge-spin" title="Working">
          <Spinner />
        </span>
      );
    case 'check':
      return (
        <span className="badge" style={{ background: 'var(--done)' }} title="OK">
          <CheckIcon size={10} strokeWidth={2.4} />
        </span>
      );
    case 'alert':
      return (
        <span className="badge" style={{ background: 'var(--attention)' }} title="Needs you">
          !
        </span>
      );
    case 'error':
      return (
        <span className="badge" style={{ background: 'var(--attention)' }} title="Error">
          <CloseIcon size={10} strokeWidth={2.4} />
        </span>
      );
    case 'count':
      return (
        <span
          className="badge"
          style={{ background: badge.tone === 'attention' ? 'var(--attention)' : 'var(--review)' }}
          title={`${badge.n}`}
        >
          {badge.n}
        </span>
      );
  }
}

const BORDER: Partial<Record<Tone, string>> = {
  working: 'var(--working-border)',
  review: 'var(--review-border)',
  attention: 'var(--attention-border)',
};

export function FlowNode({ data }: NodeProps<FlowNodeType>) {
  const color = GLYPH_COLOR[data.tone];
  const wide = data.shape === 'agent' || data.shape === 'task';
  const label = wide ? undefined : data.title;
  const ariaLabel = `${data.title}, ${data.subtitle}`;

  if (data.shape === 'task-group') {
    return (
      <section
        className="fnode-task-group"
        style={{ height: data.height, width: data.width }}
        aria-label={data.title}
      >
        <Handle type="target" id="tasks" position={Position.Left} style={{ top: 32 }} isConnectable={false} />
        <div className="task-group-head">
          <GlyphIcon glyph={data.glyph} color={color} size={24} />
          <div>
            <b>{data.title}</b>
            <span>{data.subtitle}</span>
          </div>
          <span className="task-group-count">{data.taskCount}</span>
        </div>
        {!data.taskCount && (
          <div className="task-group-empty">All clear. This agent has no tasks in its queue.</div>
        )}
      </section>
    );
  }

  return (
    <div className={`fnode fnode-${data.shape}`}>
      {data.shape !== 'trigger' && data.shape !== 'sub' && data.shape !== 'task' && (
        <Handle type="target" position={Position.Left} style={{ top: 44 }} isConnectable={false} />
      )}
      {data.shape === 'sub' && (
        <Handle type="target" id="top" position={Position.Top} isConnectable={false} />
      )}
      <button
        type="button"
        className="fnode-box nodrag"
        aria-label={ariaLabel}
        aria-pressed={data.selected}
        aria-expanded={data.shape === 'agent' ? data.expanded : undefined}
        title={ariaLabel}
        onClick={() => data.onPick(data.id)}
        style={{
          borderColor: data.selected ? 'var(--accent)' : BORDER[data.tone],
          boxShadow: data.selected ? '0 0 0 2px var(--accent)' : undefined,
        }}
      >
        <GlyphIcon glyph={data.glyph} color={color} size={data.shape === 'sub' ? 22 : wide ? 28 : 32} />
        {wide && (
          <span className="fnode-text">
            {data.meta && <span className="fnode-meta">{data.meta}</span>}
            <b>{data.title}</b>
            <span
              className={data.shape === 'task' ? `task-state tone-${data.tone}` : undefined}
              style={data.shape === 'task' ? { color: `var(--${data.tone}-fg)` } : undefined}
            >
              {data.subtitle}
            </span>
          </span>
        )}
        {data.shape === 'agent' && (
          <span className="fnode-task-count" aria-hidden="true">
            {data.taskCount}
            <span>{data.expanded ? '−' : '+'}</span>
          </span>
        )}
        {data.badge && <BadgeView badge={data.badge} />}
      </button>
      {label && (
        <div className="fnode-label">
          {data.shape === 'sub' ? data.subtitle : label}
          {data.shape !== 'sub' && (
            <>
              <br />
              <span>{data.subtitle}</span>
            </>
          )}
        </div>
      )}
      {data.shape !== 'person' && data.shape !== 'sub' && data.shape !== 'task' && (
        <Handle type="source" position={Position.Right} style={{ top: 44 }} isConnectable={false} />
      )}
      {data.shape === 'agent' && data.title === 'Planner' && (
        <Handle type="source" id="bottom" position={Position.Bottom} isConnectable={false} />
      )}
    </div>
  );
}
