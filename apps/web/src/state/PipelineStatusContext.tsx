import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AgentToUi, PipelineNodeView } from '@pmh/core';
import { useAgent } from '../agent/AgentProvider.js';

/**
 * In-memory cache of the agent's pipeline nodes, built from the last `pipeline`
 * snapshot and subsequent `pipelineNode` updates. Feeds the Journey's stage
 * status and the atmosphere mood. Nothing is persisted and nothing is sent to
 * the agent: this context only listens to the existing event stream.
 */
export interface PipelineStatusValue {
  nodes: readonly PipelineNodeView[];
}

const EMPTY_NODES: readonly PipelineNodeView[] = [];
const DEFAULT_VALUE: PipelineStatusValue = { nodes: EMPTY_NODES };

const PipelineStatusContext = createContext<PipelineStatusValue>(DEFAULT_VALUE);

/**
 * Pure reducer applying one agent event to the cached nodes, matching
 * `LaunchPage`'s handling: a `pipeline` snapshot replaces the list, a
 * `pipelineNode` update replaces the node with the same `nodeId` or appends it.
 * Any other event returns `nodes` unchanged (same reference).
 */
export function applyPipelineEvent(
  nodes: readonly PipelineNodeView[],
  event: AgentToUi,
): readonly PipelineNodeView[] {
  if (event.type === 'pipeline') return event.nodes;
  if (event.type === 'pipelineNode') {
    const i = nodes.findIndex((n) => n.nodeId === event.node.nodeId);
    if (i === -1) return [...nodes, event.node];
    const next = [...nodes];
    next[i] = event.node;
    return next;
  }
  return nodes;
}

/** Must be mounted inside `AgentProvider`. */
export function PipelineStatusProvider({ children }: { children: ReactNode }) {
  const [nodes, setNodes] = useState<readonly PipelineNodeView[]>(EMPTY_NODES);

  const onEvent = useCallback((e: AgentToUi) => {
    if (e.type === 'pipeline' || e.type === 'pipelineNode') {
      setNodes((prev) => applyPipelineEvent(prev, e));
    }
  }, []);

  useAgent(onEvent);

  const value = useMemo<PipelineStatusValue>(() => ({ nodes }), [nodes]);
  return <PipelineStatusContext.Provider value={value}>{children}</PipelineStatusContext.Provider>;
}

/** Cached pipeline nodes. Outside a provider this returns an empty list. */
export function usePipelineStatus(): PipelineStatusValue {
  return useContext(PipelineStatusContext);
}
