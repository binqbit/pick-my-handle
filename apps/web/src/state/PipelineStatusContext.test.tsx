import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentToUi, PipelineNodeView } from '@pmh/core';
import { applyPipelineEvent, usePipelineStatus } from './PipelineStatusContext.js';

const node = (nodeId: string, status: PipelineNodeView['status']): PipelineNodeView => ({
  nodeId,
  kind: 'service',
  displayName: nodeId,
  viewKey: nodeId,
  status,
  detail: '',
});

describe('applyPipelineEvent', () => {
  it('replaces the list on a pipeline snapshot', () => {
    const next = [node('a', 'queued')];
    expect(applyPipelineEvent([node('x', 'done')], { type: 'pipeline', nodes: next })).toBe(next);
  });

  it('upserts by nodeId on a pipelineNode update', () => {
    const start = [node('a', 'queued'), node('b', 'queued')];
    const updated = applyPipelineEvent(start, { type: 'pipelineNode', node: node('b', 'working') });
    expect(updated.map((n) => [n.nodeId, n.status])).toEqual([
      ['a', 'queued'],
      ['b', 'working'],
    ]);
    const appended = applyPipelineEvent(updated, {
      type: 'pipelineNode',
      node: node('c', 'opening'),
    });
    expect(appended.map((n) => n.nodeId)).toEqual(['a', 'b', 'c']);
    expect(start[1]!.status).toBe('queued');
  });

  it('ignores unrelated events', () => {
    const start = [node('a', 'queued')];
    expect(applyPipelineEvent(start, { type: 'agentReady' } as AgentToUi)).toBe(start);
  });
});

describe('usePipelineStatus', () => {
  it('returns an empty list outside a provider', () => {
    function Probe() {
      return <span>{usePipelineStatus().nodes.length}</span>;
    }
    render(<Probe />);
    expect(screen.getByText('0')).toBeInTheDocument();
  });
});
