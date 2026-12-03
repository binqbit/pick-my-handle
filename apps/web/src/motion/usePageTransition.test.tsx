import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerSandbox } from './sandboxPresence';
import { stageIndexOf, usePageTransition } from './usePageTransition';
import type { TransitionNavigate } from './usePageTransition';

/** `document` with a writable, optional `startViewTransition` (jsdom lacks it). */
type Doc = { startViewTransition?: unknown };

let nav!: TransitionNavigate;
function Probe() {
  nav = usePageTransition();
  return <output data-testid="path">{useLocation().pathname}</output>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Probe />
    </MemoryRouter>,
  );
}

/** Installs a `startViewTransition` that runs the update callback but never finishes. */
function installNeverFinishing() {
  const start = vi.fn((update: () => void) => {
    update();
    return { finished: new Promise(() => {}), ready: Promise.resolve(), skipTransition: () => {} };
  });
  (document as unknown as Doc).startViewTransition = start;
  return start;
}

afterEach(() => {
  delete (document as unknown as Doc).startViewTransition;
  delete document.documentElement.dataset.dir;
});

describe('stageIndexOf', () => {
  it('maps routes to stage indices, ignoring query and hash', () => {
    expect(stageIndexOf('/')).toBe(0);
    expect(stageIndexOf('/plan?x=1')).toBe(1);
    expect(stageIndexOf('/registry#top')).toBe(6);
    expect(stageIndexOf('/nowhere')).toBe(-1);
  });
});

describe('usePageTransition', () => {
  it('changes the route synchronously inside a view transition with the right direction', () => {
    const start = installNeverFinishing();
    renderAt('/plan');
    act(() => nav('/launch'));
    expect(screen.getByTestId('path')).toHaveTextContent('/launch');
    expect(start).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.dir).toBe('fwd');

    act(() => nav('/'));
    expect(screen.getByTestId('path')).toHaveTextContent(/^\/$/);
    expect(document.documentElement.dataset.dir).toBe('back');
  });

  it('navigates without a transition while a sandbox is mounted', () => {
    const start = installNeverFinishing();
    const release = registerSandbox();
    try {
      renderAt('/');
      act(() => nav('/plan'));
      expect(screen.getByTestId('path')).toHaveTextContent('/plan');
      expect(start).not.toHaveBeenCalled();
      expect(document.documentElement.dataset.dir).toBeUndefined();
    } finally {
      release();
    }
  });

  it('navigates normally when the API is unsupported', () => {
    renderAt('/');
    act(() => nav('/prepare'));
    expect(screen.getByTestId('path')).toHaveTextContent('/prepare');
    expect(document.documentElement.dataset.dir).toBeUndefined();
  });
});
