import type { PipelineNodeView } from '@pmh/core';

/**
 * Pure reorder logic for the Register pipeline (Requirements 11.5–11.8).
 *
 * Both the mouse (native DnD) path and the keyboard path work on the
 * subsequence of *movable* nodes only: `done` / `failed` nodes keep their
 * index in the list, and movable nodes are permuted among the remaining
 * slots. Both paths build the `pipelineReorder` payload with
 * `reorderPayload`, so the same final order always yields the same payload.
 */

type Status = PipelineNodeView['status'];

/** A node can be reordered unless it's already finished or failed. */
export function isMovable(status: Status): boolean {
  return status !== 'done' && status !== 'failed';
}

/**
 * The `order` field of the `pipelineReorder` message: ids of all still-movable
 * nodes, in list order. Matches what LaunchPage has always sent (this includes
 * an in-progress node, which the agent pauses and requeues).
 */
export function reorderPayload(nodes: readonly PipelineNodeView[]): string[] {
  return nodes.filter((n) => isMovable(n.status)).map((n) => n.nodeId);
}

/**
 * Move the movable node at movable-rank `fromRank` to movable-rank `toRank`,
 * leaving every fixed node at its index.
 */
function moveAmongMovable(
  nodes: readonly PipelineNodeView[],
  fromRank: number,
  toRank: number,
): PipelineNodeView[] {
  const movable = nodes.filter((n) => isMovable(n.status));
  const [moved] = movable.splice(fromRank, 1);
  movable.splice(toRank, 0, moved!);
  let k = 0;
  return nodes.map((n) => (isMovable(n.status) ? movable[k++]! : n));
}

/** Number of movable nodes strictly before `index`. */
function movableRankAt(nodes: readonly PipelineNodeView[], index: number): number {
  let rank = 0;
  for (let j = 0; j < index && j < nodes.length; j++) if (isMovable(nodes[j]!.status)) rank++;
  return rank;
}

function sameOrder(a: readonly PipelineNodeView[], b: readonly PipelineNodeView[]): boolean {
  return a.length === b.length && a.every((n, i) => n.nodeId === b[i]!.nodeId);
}

export interface KeyboardReorderResult {
  nodes: PipelineNodeView[];
  announcement: string;
}

/**
 * One keyboard move of the grabbed node (design: "Pipeline keyboard reorder").
 * ArrowUp / ArrowDown move it to the nearest movable slot in that direction,
 * skipping fixed `done` / `failed` nodes. Does not send anything; the caller
 * (see `reorderSession`) sends the payload on drop.
 */
export function keyboardReorder(
  nodes: readonly PipelineNodeView[],
  grabbedId: string | null,
  key: string,
): KeyboardReorderResult {
  const same = { nodes: [...nodes], announcement: '' };
  if (grabbedId === null) return same;
  const i = nodes.findIndex((n) => n.nodeId === grabbedId);
  if (i < 0 || !isMovable(nodes[i]!.status)) return same;

  let step: number;
  if (key === 'ArrowUp') step = -1;
  else if (key === 'ArrowDown') step = 1;
  else return same;

  let target = i + step;
  while (target >= 0 && target < nodes.length && !isMovable(nodes[target]!.status)) target += step;

  if (target < 0 || target >= nodes.length) {
    return { nodes: [...nodes], announcement: 'Cannot move further' };
  }

  // `target` is a movable slot, so the grabbed node takes its movable rank.
  const next = moveAmongMovable(nodes, movableRankAt(nodes, i), movableRankAt(nodes, target));
  return {
    nodes: next,
    announcement: `${nodes[i]!.displayName} moved to position ${target + 1}`,
  };
}

export interface MouseDropResult {
  nodes: PipelineNodeView[];
  /** `pipelineReorder` order to send, or null when nothing changed. */
  payload: string[] | null;
}

/**
 * Drop handler for native DnD: move `fromId` to `toIndex` (the index of the
 * card it was dropped on). This is the existing LaunchPage splice
 * (remove at `from`, insert at `toIndex`) with one change: the resulting
 * movable order is written back into the movable slots, so `done` / `failed`
 * nodes keep their index.
 */
export function mouseDrop(
  nodes: readonly PipelineNodeView[],
  fromId: string,
  toIndex: number,
): MouseDropResult {
  const noop = { nodes: [...nodes], payload: null };
  const fromIdx = nodes.findIndex((n) => n.nodeId === fromId);
  if (fromIdx < 0 || !isMovable(nodes[fromIdx]!.status)) return noop;
  if (toIndex < 0 || toIndex >= nodes.length || toIndex === fromIdx) return noop;

  const spliced = [...nodes];
  const [moved] = spliced.splice(fromIdx, 1);
  spliced.splice(toIndex, 0, moved!);
  const movable = spliced.filter((n) => isMovable(n.status));
  let k = 0;
  const next = nodes.map((n) => (isMovable(n.status) ? movable[k++]! : n));

  if (sameOrder(next, nodes)) return noop;
  return { nodes: next, payload: reorderPayload(next) };
}

/** Keyboard reorder session: null when nothing is picked up. */
export type ReorderSessionState = { grabbedId: string; originalOrder: string[] } | null;

export interface ReorderSessionResult {
  state: ReorderSessionState;
  nodes: PipelineNodeView[];
  /** `pipelineReorder` order to send, or null to send nothing. */
  payload: string[] | null;
  announcement: string;
}

function isSpace(key: string): boolean {
  return key === ' ' || key === 'Spacebar' || key === 'Space';
}

/** Put `nodes` back in `order`; nodes that appeared meanwhile keep their relative order at the end. */
function restoreOrder(
  nodes: readonly PipelineNodeView[],
  order: readonly string[],
): PipelineNodeView[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n] as const));
  const restored = order.flatMap((id) => {
    const n = byId.get(id);
    return n ? [n] : [];
  });
  const known = new Set(order);
  return [...restored, ...nodes.filter((n) => !known.has(n.nodeId))];
}

/**
 * Keyboard reorder session reducer (Requirements 11.5, 11.6).
 * - Space with no session picks up `focusedId` (the node whose grip has focus).
 * - ArrowUp / ArrowDown move the grabbed node one movable slot.
 * - Space drops: sends the payload if the order changed.
 * - Escape restores the original order and sends nothing.
 */
export function reorderSession(
  state: ReorderSessionState,
  key: string,
  nodes: readonly PipelineNodeView[],
  focusedId?: string,
): ReorderSessionResult {
  const idle = { state, nodes: [...nodes], payload: null, announcement: '' };

  if (state === null) {
    if (!isSpace(key) || focusedId === undefined) return idle;
    const i = nodes.findIndex((n) => n.nodeId === focusedId);
    if (i < 0 || !isMovable(nodes[i]!.status)) return idle;
    return {
      state: { grabbedId: focusedId, originalOrder: nodes.map((n) => n.nodeId) },
      nodes: [...nodes],
      payload: null,
      announcement: `${nodes[i]!.displayName} picked up, position ${i + 1} of ${nodes.length}. Use arrow keys to move, Space to drop, Escape to cancel.`,
    };
  }

  const name = nodes.find((n) => n.nodeId === state.grabbedId)?.displayName ?? 'Item';

  if (key === 'Escape' || key === 'Esc') {
    const restored = restoreOrder(nodes, state.originalOrder);
    const pos = restored.findIndex((n) => n.nodeId === state.grabbedId) + 1;
    return {
      state: null,
      nodes: restored,
      payload: null,
      announcement: `Reorder cancelled. ${name} returned to position ${pos}.`,
    };
  }

  if (isSpace(key)) {
    const pos = nodes.findIndex((n) => n.nodeId === state.grabbedId) + 1;
    const original = restoreOrder(nodes, state.originalOrder);
    const changed = !sameOrder(nodes, original);
    return {
      state: null,
      nodes: [...nodes],
      payload: changed ? reorderPayload(nodes) : null,
      announcement: `${name} dropped at position ${pos}.`,
    };
  }

  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const r = keyboardReorder(nodes, state.grabbedId, key);
    return { state, nodes: r.nodes, payload: null, announcement: r.announcement };
  }

  return idle;
}
