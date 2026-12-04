import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { delay, sleep } from './timing.js';

describe('shared/timing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sleep(0) resolves after timers advance', async () => {
    let done = false;
    void sleep(0).then(() => {
      done = true;
    });
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });

  it('sleep(10) does not resolve before 10 ms and resolves at 10 ms', async () => {
    let done = false;
    void sleep(10).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(9);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it('delay is the same function as sleep', () => {
    expect(delay).toBe(sleep);
  });
});
