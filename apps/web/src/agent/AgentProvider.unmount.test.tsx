import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentProvider } from './AgentProvider';

/** Controllable socket that records every instance and close() call. */
class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  closed = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(): void {}
  close(): void {
    this.closed++;
    this.readyState = 3;
    this.onclose?.();
  }
}

const RealWebSocket = globalThis.WebSocket;

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.instances = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.WebSocket = RealWebSocket;
});

describe('AgentProvider unmount', () => {
  it('cancels a pending reconnect timer and never connects again', () => {
    const { unmount } = render(<AgentProvider>x</AgentProvider>);
    expect(FakeSocket.instances).toHaveLength(1);

    // Connection drops: a reconnect is scheduled.
    act(() => {
      FakeSocket.instances[0]?.onclose?.();
    });
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('closes the open socket and does not reconnect after the close event', () => {
    const { unmount } = render(<AgentProvider>x</AgentProvider>);
    const socket = FakeSocket.instances[0]!;
    act(() => {
      socket.readyState = 1;
      socket.onopen?.();
    });

    unmount();
    expect(socket.closed).toBe(1);
    // The close handler fired during unmount must not schedule a retry.
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(FakeSocket.instances).toHaveLength(1);
  });
});
