import { describe, expect, it } from 'vitest';
import type { SessionStatusKind } from '@pmh/core';
import { detectNewNeedsHuman } from './attention';

const n = (nodeId: string, status: SessionStatusKind) => ({ nodeId, status });

describe('detectNewNeedsHuman', () => {
  it('returns the node that just entered needsHuman', () => {
    const prev = [n('email', 'done'), n('github', 'working')];
    const next = [n('email', 'done'), n('github', 'needsHuman')];
    expect(detectNewNeedsHuman(prev, next)).toBe(next[1]);
  });

  it('does not re-report a node that was already needsHuman', () => {
    const prev = [n('email', 'needsHuman'), n('github', 'working')];
    const next = [n('email', 'needsHuman'), n('github', 'working')];
    expect(detectNewNeedsHuman(prev, next)).toBeNull();
  });

  it('returns null when no node needs the user', () => {
    expect(detectNewNeedsHuman([], [n('email', 'working')])).toBeNull();
  });

  it('picks the first newly waiting node in next-list order, including newly added nodes', () => {
    const prev = [n('email', 'needsHuman')];
    const next = [n('email', 'needsHuman'), n('x', 'needsHuman'), n('npm', 'needsHuman')];
    expect(detectNewNeedsHuman(prev, next)?.nodeId).toBe('x');
  });
});
