import { describe, expect, it } from 'vitest';
import type { PipelineNodeView } from '@pmh/core';
import {
  isMovable,
  keyboardReorder,
  mouseDrop,
  reorderPayload,
  reorderSession,
  type ReorderSessionState,
} from './reorder';

function node(nodeId: string, status: PipelineNodeView['status'] = 'queued'): PipelineNodeView {
  return {
    nodeId,
    kind: 'service',
    displayName: nodeId.toUpperCase(),
    viewKey: nodeId,
    status,
    detail: '',
  };
}
const ids = (ns: PipelineNodeView[]) => ns.map((n) => n.nodeId);

/** The exact splice + payload LaunchPage.onDrop does today. */
function legacyDropPayload(nodes: PipelineNodeView[], from: string, target: string): string[] {
  const next = [...nodes];
  const fromIdx = next.findIndex((n) => n.nodeId === from);
  const toIdx = next.findIndex((n) => n.nodeId === target);
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved!);
  return next.filter((n) => isMovable(n.status)).map((n) => n.nodeId);
}

function runSession(nodes: PipelineNodeView[], keys: string[], focusedId: string) {
  let state: ReorderSessionState = null;
  let cur = nodes;
  const payloads: string[][] = [];
  const announcements: string[] = [];
  for (const key of keys) {
    const r = reorderSession(state, key, cur, focusedId);
    state = r.state;
    cur = r.nodes;
    if (r.payload) payloads.push(r.payload);
    announcements.push(r.announcement);
  }
  return { state, nodes: cur, payloads, announcements };
}

describe('isMovable / reorderPayload', () => {
  it('only done and failed are fixed', () => {
    expect(isMovable('done')).toBe(false);
    expect(isMovable('failed')).toBe(false);
    for (const s of [
      'queued',
      'opening',
      'working',
      'waitingForAgent',
      'needsHuman',
      'needsConfig',
      'unverified',
    ] as const) {
      expect(isMovable(s)).toBe(true);
    }
  });

  it('payload lists movable ids in order', () => {
    expect(
      reorderPayload([node('a', 'done'), node('b', 'working'), node('c', 'failed'), node('d')]),
    ).toEqual(['b', 'd']);
  });
});

describe('keyboardReorder', () => {
  const list = [node('a'), node('b', 'done'), node('c'), node('d', 'failed'), node('e')];

  it('skips over fixed nodes and keeps them in place', () => {
    const r = keyboardReorder(list, 'a', 'ArrowDown');
    expect(ids(r.nodes)).toEqual(['c', 'b', 'a', 'd', 'e']);
    expect(r.announcement).toBe('A moved to position 3');
    expect(r.nodes[1]!.nodeId).toBe('b');
    expect(r.nodes[3]!.nodeId).toBe('d');
  });

  it('announces "Cannot move further" at the edges', () => {
    expect(keyboardReorder(list, 'a', 'ArrowUp')).toEqual({
      nodes: list,
      announcement: 'Cannot move further',
    });
    expect(keyboardReorder(list, 'e', 'ArrowDown').announcement).toBe('Cannot move further');
    // Only fixed nodes above: still out of bounds.
    const fixedTop = [node('x', 'done'), node('y')];
    expect(keyboardReorder(fixedTop, 'y', 'ArrowUp').announcement).toBe('Cannot move further');
  });

  it('is a no-op for a fixed, unknown, or null grabbed node, or other keys', () => {
    for (const [id, key] of [
      ['b', 'ArrowDown'],
      ['zz', 'ArrowDown'],
      [null, 'ArrowDown'],
      ['a', 'Enter'],
    ] as const) {
      expect(keyboardReorder(list, id, key)).toEqual({ nodes: list, announcement: '' });
    }
  });
});

describe('mouseDrop', () => {
  it('matches the legacy LaunchPage payload when there are no fixed nodes', () => {
    const list = [node('a'), node('b'), node('c'), node('d')];
    for (const from of ids(list)) {
      for (const target of ids(list)) {
        if (from === target) continue;
        const r = mouseDrop(list, from, ids(list).indexOf(target));
        expect(r.payload).toEqual(legacyDropPayload(list, from, target));
      }
    }
  });

  it('matches the legacy payload with fixed nodes, but keeps them at their index', () => {
    const list = [node('a', 'done'), node('b'), node('c', 'failed'), node('d'), node('e')];
    const r = mouseDrop(list, 'e', 0);
    expect(r.payload).toEqual(legacyDropPayload(list, 'e', 'a'));
    expect(ids(r.nodes)).toEqual(['a', 'e', 'c', 'b', 'd']);
  });

  it('never moves done/failed and ignores no-op drops', () => {
    const list = [node('a'), node('b', 'done')];
    expect(mouseDrop(list, 'b', 0).payload).toBeNull();
    expect(mouseDrop(list, 'a', 0).payload).toBeNull();
    expect(mouseDrop(list, 'a', 1).payload).toBeNull(); // only movable node; nothing changes
  });
});

describe('reorderSession', () => {
  const list = [node('a'), node('b', 'done'), node('c'), node('d')];

  it('Space picks up, arrows move, Space drops and sends the payload', () => {
    const r = runSession(list, [' ', 'ArrowDown', 'ArrowDown', ' '], 'a');
    expect(r.state).toBeNull();
    expect(ids(r.nodes)).toEqual(['c', 'b', 'd', 'a']);
    expect(r.payloads).toEqual([['c', 'd', 'a']]);
  });

  it('Esc restores the original order and returns no payload', () => {
    const r = runSession(list, [' ', 'ArrowDown', 'ArrowDown', 'Escape'], 'a');
    expect(r.state).toBeNull();
    expect(ids(r.nodes)).toEqual(ids(list));
    expect(r.payloads).toEqual([]);
  });

  it('dropping without moving sends nothing', () => {
    expect(runSession(list, [' ', ' '], 'c').payloads).toEqual([]);
  });

  it('cannot pick up a fixed node', () => {
    const r = runSession(list, [' ', 'ArrowDown', ' '], 'b');
    expect(r.state).toBeNull();
    expect(ids(r.nodes)).toEqual(ids(list));
    expect(r.payloads).toEqual([]);
  });

  it('keyboard payload equals mouseDrop payload for the same final order', () => {
    const kb = runSession(list, [' ', 'ArrowDown', 'ArrowDown', ' '], 'a');
    const mouse = mouseDrop(list, 'a', 3);
    expect(ids(mouse.nodes)).toEqual(ids(kb.nodes));
    expect(mouse.payload).toEqual(kb.payloads[0]);
  });
});
