import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiToAgent } from '@pmh/core';
import { AgentProvider } from '../agent/AgentProvider';
import { MotionProvider } from '../motion/MotionProvider';
import { SandboxView } from './SandboxView';

/** Socket that records what the UI sends and opens only when the test says so. */
class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: UiToAgent[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw) as UiToAgent);
  }
  close() {
    this.readyState = 3;
  }
}

const RealWebSocket = globalThis.WebSocket;
beforeEach(() => {
  vi.useFakeTimers();
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.WebSocket = RealWebSocket;
  FakeSocket.last = null;
});

const count = (s: FakeSocket, type: string) => s.sent.filter((m) => m.type === type).length;

describe('SandboxView retry interval cleanup (Req 6.4, 6.6)', () => {
  it('stops re-sending openSandboxView after unmount', () => {
    const { unmount } = render(
      <MotionProvider>
        <AgentProvider>
          <SandboxView service="github" onClose={() => {}} />
        </AgentProvider>
      </MotionProvider>,
    );
    const socket = FakeSocket.last!;
    act(() => {
      socket.readyState = 1;
      socket.onopen?.();
    });

    // While mounted and not connected, the retry keeps asking to open the view.
    const before = count(socket, 'openSandboxView');
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(count(socket, 'openSandboxView')).toBeGreaterThan(before);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    const opens = count(socket, 'openSandboxView');

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(count(socket, 'openSandboxView')).toBe(opens);
  });
});
