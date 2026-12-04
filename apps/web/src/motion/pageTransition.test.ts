import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPageTransitionController, decideTransition } from './pageTransition';
import type { TransitionHost, ViewTransitionLike } from './pageTransition';
import { isSandboxMounted, registerSandbox } from './sandboxPresence';

const base = { reduced: false, supported: true, sandboxMounted: false };

describe('decideTransition', () => {
  it('goes forward or back by stage index', () => {
    expect(decideTransition({ ...base, fromIndex: 0, toIndex: 1 })).toBe('fwd');
    expect(decideTransition({ ...base, fromIndex: 6, toIndex: 2 })).toBe('back');
  });

  it('does nothing for the same stage', () => {
    expect(decideTransition({ ...base, fromIndex: 3, toIndex: 3 })).toBe('none');
  });

  it('fades when either side is an unknown route', () => {
    expect(decideTransition({ ...base, fromIndex: -1, toIndex: 2 })).toBe('fade');
    expect(decideTransition({ ...base, fromIndex: 2, toIndex: -1 })).toBe('fade');
  });

  it('never transitions under reduced motion, without the API, or with a live sandbox', () => {
    expect(decideTransition({ ...base, fromIndex: 0, toIndex: 1, reduced: true })).toBe('none');
    expect(decideTransition({ ...base, fromIndex: 0, toIndex: 1, supported: false })).toBe('none');
    expect(decideTransition({ ...base, fromIndex: 0, toIndex: 1, sandboxMounted: true })).toBe(
      'none',
    );
    expect(decideTransition({ ...base, fromIndex: -1, toIndex: 1, reduced: true })).toBe('none');
  });
});

/** A fake View Transitions host: the update callback runs on `flushUpdates()`, `finish()` resolves `finished`. */
function fakeHost() {
  const el = document.createElement('html');
  interface Fake extends ViewTransitionLike {
    skipped: boolean;
    update: () => void;
    finish: () => void;
  }
  const transitions: Fake[] = [];
  const host: TransitionHost = {
    documentElement: el,
    startViewTransition: vi.fn((update: () => void) => {
      let resolve!: () => void;
      const finished = new Promise<void>((r) => (resolve = r));
      const t: Fake = {
        finished,
        ready: Promise.resolve(),
        skipped: false,
        update,
        finish: resolve,
        skipTransition() {
          // Real browsers run the pending update, then settle `finished`.
          t.skipped = true;
          update();
          resolve();
        },
      };
      transitions.push(t);
      return t;
    }),
  };
  return { host, el, transitions };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('createPageTransitionController', () => {
  it('sets data-dir, navigates through flush inside the transition, and clears data-dir on finish', async () => {
    const { host, el, transitions } = fakeHost();
    const flush = vi.fn((fn: () => void) => fn());
    const ctl = createPageTransitionController({ host: () => host, flush });
    const navigate = vi.fn();

    ctl.run('fwd', navigate);
    expect(el.dataset.dir).toBe('fwd');
    expect(ctl.activeKind).toBe('fwd');
    expect(host.startViewTransition).toHaveBeenCalledTimes(1);

    transitions[0]!.update();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);

    transitions[0]!.finish();
    await settle();
    expect(el.dataset.dir).toBeUndefined();
    expect(ctl.active).toBeNull();
  });

  it('skips the active transition when a new one starts, keeping navigations in order', async () => {
    const { host, el, transitions } = fakeHost();
    const ctl = createPageTransitionController({ host: () => host });
    const order: string[] = [];

    ctl.run('fwd', () => order.push('a'));
    ctl.run('back', () => order.push('b'));
    expect(transitions[0]!.skipped).toBe(true);
    expect(transitions[1]!.skipped).toBe(false);
    expect(order).toEqual(['a']);
    expect(el.dataset.dir).toBe('back');

    // The skipped transition settling must not clear the newer data-dir.
    await settle();
    expect(el.dataset.dir).toBe('back');

    transitions[1]!.update();
    transitions[1]!.update();
    expect(order).toEqual(['a', 'b']);
    transitions[1]!.finish();
    await settle();
    expect(el.dataset.dir).toBeUndefined();
  });

  it("navigates directly for 'none', skipping any active transition and leaving data-dir unset", () => {
    const { host, el, transitions } = fakeHost();
    const ctl = createPageTransitionController({ host: () => host });
    const first = vi.fn();
    const second = vi.fn();

    ctl.run('fwd', first);
    ctl.run('none', second);
    expect(transitions[0]!.skipped).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(el.dataset.dir).toBeUndefined();
    expect(host.startViewTransition).toHaveBeenCalledTimes(1);
  });

  it('falls back to a plain navigate when the API is missing or throws', () => {
    const el = document.createElement('html');
    const missing = createPageTransitionController({ host: () => ({ documentElement: el }) });
    const nav1 = vi.fn();
    missing.run('fwd', nav1);
    expect(nav1).toHaveBeenCalledTimes(1);
    expect(el.dataset.dir).toBeUndefined();

    const throwing = createPageTransitionController({
      host: () => ({
        documentElement: el,
        startViewTransition: () => {
          throw new Error('InvalidStateError');
        },
      }),
    });
    const nav2 = vi.fn();
    throwing.run('back', nav2);
    expect(nav2).toHaveBeenCalledTimes(1);
    expect(el.dataset.dir).toBeUndefined();
    expect(throwing.active).toBeNull();
  });
});

describe('sandboxPresence', () => {
  const releases: Array<() => void> = [];
  afterEach(() => releases.splice(0).forEach((r) => r()));

  it('counts mounts and ignores repeated releases', () => {
    expect(isSandboxMounted()).toBe(false);
    const a = registerSandbox();
    const b = registerSandbox();
    releases.push(a, b);
    a();
    a();
    expect(isSandboxMounted()).toBe(true);
    b();
    expect(isSandboxMounted()).toBe(false);
  });
});
