import type { PipelineNodeView } from '@pmh/core';

type AttentionNode = Pick<PipelineNodeView, 'nodeId' | 'status'>;

/**
 * Returns the node that has just entered `needsHuman`: it is `needsHuman` in
 * `nextNodes` but was not `needsHuman` (or was absent) in `prevNodes`. When
 * several nodes enter at once, the first in `nextNodes` order wins. Returns
 * null when no node newly needs the user.
 */
export function detectNewNeedsHuman<T extends AttentionNode>(
  prevNodes: readonly AttentionNode[],
  nextNodes: readonly T[],
): T | null {
  const alreadyWaiting = new Set(
    prevNodes.filter((n) => n.status === 'needsHuman').map((n) => n.nodeId),
  );
  return nextNodes.find((n) => n.status === 'needsHuman' && !alreadyWaiting.has(n.nodeId)) ?? null;
}
