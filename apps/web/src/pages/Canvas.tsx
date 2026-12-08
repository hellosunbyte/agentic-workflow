import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  Background,
  BackgroundVariant,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useNodesInitialized,
  type Edge,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import type { Tone } from '@control-room/shared';
import { buildGraph, type PanelInfo } from '../canvas/graph';
import { FlowNode, type FlowNodeType } from '../canvas/FlowNode';
import { CloseIcon, FitIcon, ZoomInIcon, ZoomOutIcon } from '../components/icons';
import { useProject } from '../layouts/ProjectLayout';
import { PlanBanner } from '../components/PlanBanner';
import { money } from '../lib/format';

const nodeTypes = { cr: FlowNode };

export function CanvasPage() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}

function CanvasInner() {
  const { detail, base } = useProject();
  const [sel, setSel] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const update = () => setCompact(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const expanded = detail.agents.find((agent) => agent.id === expandedId);
  const activeAgentId = expanded?.id;
  const graph = useMemo(
    () => buildGraph(detail, base, expanded?.id, { page, compact }),
    [detail, base, expanded?.id, page, compact],
  );
  const flow = useReactFlow();
  const initialized = useNodesInitialized();
  const pick = useCallback(
    (id: string) => {
      if (detail.agents.some((agent) => agent.id === id)) {
        setExpandedId((current) => (current === id ? null : id));
        setPage(0);
        setSel(null);
      } else {
        setSel(id);
      }
    },
    [detail.agents],
  );

  const nodes: FlowNodeType[] = useMemo(
    () =>
      graph.nodes.map((n) => ({
        id: n.id,
        type: 'cr',
        position: { x: n.x, y: n.y },
        data: { ...n, selected: n.id === sel || n.id === expanded?.id, onPick: pick },
        zIndex: n.shape === 'task-group' ? -1 : 0,
        draggable: false,
        selectable: false,
      })),
    [graph, sel, expanded?.id, pick],
  );

  const edges: Edge[] = useMemo(
    () =>
      graph.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle,
        targetHandle: e.targetHandle,
        type: e.variant === 'sub' ? 'straight' : 'smoothstep',
        markerEnd:
          e.variant === 'sub'
            ? undefined
            : {
                type: MarkerType.ArrowClosed,
                width: 16,
                height: 16,
                color: e.variant === 'task' ? 'var(--accent)' : 'var(--edge)',
              },
        label: e.label,
        labelBgPadding: [4, 2] as [number, number],
        className: e.variant,
        ariaLabel: e.description,
        focusable: false,
      })),
    [graph],
  );

  const panel = sel ? graph.panels[sel] : undefined;

  const hasPanel = Boolean(panel);
  const fit = useCallback(() => {
    return flow.fitView({
      nodes: activeAgentId ? [{ id: `tasks:${activeAgentId}` }] : undefined,
      padding: {
        top: '88px',
        bottom: hasPanel && compact ? '310px' : '88px',
        left: '32px',
        right: hasPanel && !compact ? '388px' : '32px',
      },
      maxZoom: 1,
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240,
    });
  }, [flow, hasPanel, activeAgentId, compact]);
  const layoutKey = graph.nodes.map((node) => `${node.id}:${node.height ?? 0}`).join('|');
  useEffect(() => {
    if (!initialized) return;
    const frame = requestAnimationFrame(() => {
      void fit();
    });
    return () => cancelAnimationFrame(frame);
  }, [hasPanel, expanded?.id, initialized, layoutKey, fit]);
  const { stats, project } = detail;

  return (
    <div className="canvas-wrap">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
        minZoom={0.15}
        maxZoom={1.8}
        nodesConnectable={false}
        proOptions={{ hideAttribution: true }}
        onPaneClick={() => setSel(null)}
      >
        {/* Dot colour comes from --canvas-dot (styles.css) so it follows the theme. */}
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
      </ReactFlow>

      {!expanded &&
        (project.status !== 'active' && project.status !== 'done' ? (
          <PlanBanner detail={detail} base={base} />
        ) : project.status === 'done' ? (
          <div className="canvas-banner" role="status">
            <span className="status-dot" style={{ background: 'var(--done)' }} />
            <div className="grow">
              <b>Project done</b>
              <span className="muted">Every task is merged. Add a task to put the team back to work.</span>
            </div>
            <Link className="btn ghost" to={`${base}/tasks`}>
              Add a task
            </Link>
          </div>
        ) : (
          !sel && <div className="canvas-hint">Select an agent to explore its tasks</div>
        ))}

      {expanded && (
        <div className="canvas-focus" aria-label="Expanded agent" role="region">
          <button
            className="btn ghost sm"
            onClick={() => {
              setExpandedId(null);
              setSel(null);
            }}
          >
            ← Workflow
          </button>
          <span className="canvas-focus-name">
            {expanded.name}
            <span>{graph.nodes.find((node) => node.id === expanded.id)?.taskCount} tasks</span>
          </span>
          <button className="btn ghost sm" onClick={() => setSel(expanded.id)}>
            Agent details
          </button>
          {graph.expansion && graph.expansion.pages > 1 && (
            <div className="canvas-task-paging" aria-label="Task pages">
              <button
                className="icon-btn"
                aria-label="Previous tasks"
                disabled={graph.expansion.page === 0}
                onClick={() => {
                  setPage(graph.expansion!.page - 1);
                  setSel(null);
                }}
              >
                ‹
              </button>
              <span aria-live="polite">
                {graph.expansion.page + 1} / {graph.expansion.pages}
              </span>
              <button
                className="icon-btn"
                aria-label="Next tasks"
                disabled={graph.expansion.page + 1 === graph.expansion.pages}
                onClick={() => {
                  setPage(graph.expansion!.page + 1);
                  setSel(null);
                }}
              >
                ›
              </button>
            </div>
          )}
        </div>
      )}

      <div className="canvas-zoom">
        <button type="button" className="icon-btn" aria-label="Fit to view" onClick={() => fit()}>
          <FitIcon size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label="Zoom in" onClick={() => flow.zoomIn()}>
          <ZoomInIcon size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label="Zoom out" onClick={() => flow.zoomOut()}>
          <ZoomOutIcon size={16} />
        </button>
      </div>

      <div className="status-pill" role="status">
        <span className="item">
          <span className="status-dot" style={{ width: 8, height: 8, background: 'var(--working)' }} />
          {stats.agentsWorking} {stats.agentsWorking === 1 ? 'agent' : 'agents'} working
        </span>
        <span className="sep">·</span>
        <Link
          to={`${base}/decisions`}
          className="item"
          style={{ color: stats.decisionsOpen ? 'var(--attention-fg)' : undefined }}
        >
          <span
            className="status-dot"
            style={{
              width: 8,
              height: 8,
              background: stats.decisionsOpen ? 'var(--attention)' : 'var(--idle)',
            }}
          />
          {stats.decisionsOpen} waiting on you
        </Link>
        {stats.currentMilestone && (
          <>
            <span className="sep">·</span>
            <span>
              Milestone {stats.currentMilestone.position} · {stats.currentMilestone.percent}%
            </span>
          </>
        )}
        <span className="sep">·</span>
        <span>
          {money(stats.spendThisWeekUsd)} of {money(project.settings.weeklyBudgetUsd)} this week
        </span>
      </div>

      {panel && <NodePanel panel={panel} onClose={() => setSel(null)} />}
    </div>
  );
}

const TONE_CLASS: Record<Tone, string> = {
  working: 'tone-working',
  review: 'tone-review',
  attention: 'tone-attention',
  done: 'tone-done',
  idle: 'tone-idle',
};

function NodePanel({ panel, onClose }: { panel: PanelInfo; onClose: () => void }) {
  return (
    <aside className="node-panel" aria-label="Node details">
      <div className="node-panel-head">
        <div>
          <div className="node-panel-kind">{panel.kind}</div>
          <h2>{panel.name}</h2>
        </div>
        <button type="button" className="icon-btn" aria-label="Close panel" onClick={onClose}>
          <CloseIcon size={14} />
        </button>
      </div>
      <div className={`pill ${TONE_CLASS[panel.tone]}`}>{panel.status}</div>
      <div className="section">
        <div>Right now</div>
        <div>{panel.now}</div>
      </div>
      <div className="section">
        <div>Owns</div>
        <div>{panel.owns}</div>
      </div>
      {panel.recent.length > 0 && (
        <div className="section">
          <div>Recent</div>
          {panel.recent.map((r, i) => (
            <div key={i} className="log-line">
              {r}
            </div>
          ))}
        </div>
      )}
      {panel.action && (
        <div className="node-panel-action">
          <Link className="btn primary lg" to={panel.action.to}>
            {panel.action.label}
          </Link>
        </div>
      )}
    </aside>
  );
}
