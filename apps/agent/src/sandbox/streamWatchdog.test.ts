import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamWatchdog, STREAM_CHECK_MS, STREAM_STALL_MS } from './streamWatchdog.js';
import { ScreencastManager } from './screencast.js';
import type { BrowserSandbox } from './browserSandbox.js';

describe('StreamWatchdog (Req 6.6)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports a stalled stream within 5s, once, and re-arms on the next frame', () => {
    const onInterrupted = vi.fn();
    const wd = new StreamWatchdog(onInterrupted);
    expect(STREAM_STALL_MS + STREAM_CHECK_MS).toBeLessThanOrEqual(5000);

    vi.advanceTimersByTime(STREAM_STALL_MS - STREAM_CHECK_MS);
    expect(onInterrupted).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * STREAM_CHECK_MS);
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(wd.isInterrupted()).toBe(true);

    vi.advanceTimersByTime(10_000);
    expect(onInterrupted).toHaveBeenCalledTimes(1);

    wd.frame();
    expect(wd.isInterrupted()).toBe(false);
    vi.advanceTimersByTime(STREAM_STALL_MS + STREAM_CHECK_MS);
    expect(onInterrupted).toHaveBeenCalledTimes(2);
    wd.stop();
  });

  it('stays quiet while frames keep arriving and after stop()', () => {
    const onInterrupted = vi.fn();
    const wd = new StreamWatchdog(onInterrupted);
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(2000);
      wd.frame();
    }
    wd.stop();
    vi.advanceTimersByTime(20_000);
    expect(onInterrupted).not.toHaveBeenCalled();
  });
});

describe('ScreencastManager attach failure (Req 2.10)', () => {
  it('closes the half-open stream and leaves the sandbox untouched', async () => {
    const calls: string[] = [];
    const cdp = {
      on: () => undefined,
      send: (method: string) => {
        calls.push(method);
        return Promise.resolve();
      },
      detach: () => {
        calls.push('detach');
        return Promise.resolve();
      },
    };
    const sandboxClose = vi.fn();
    const page = {
      on: () => {
        throw new Error('attach failed');
      },
      off: () => undefined,
    };
    const sandbox = {
      getPage: () => page,
      getContext: () => ({ newCDPSession: async () => cdp }),
      close: sandboxClose,
    } as unknown as BrowserSandbox;

    const mgr = new ScreencastManager();
    await expect(mgr.open('github', sandbox, () => undefined)).rejects.toThrow('attach failed');
    expect(calls).toContain('Page.stopScreencast');
    expect(calls).toContain('detach');
    expect(sandboxClose).not.toHaveBeenCalled();
    expect(mgr.shouldSendNavigationState('github')).toBe(false);
  });
});
