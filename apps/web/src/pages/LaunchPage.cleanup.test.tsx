import { act, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiToAgent } from '@pmh/core';
import { AgentProvider } from '../agent/AgentProvider';
import { MotionProvider } from '../motion/MotionProvider';
import { LaunchProvider } from '../state/LaunchContext';
import { LaunchPage } from './LaunchPage';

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
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.WebSocket = RealWebSocket;
  FakeSocket.last = null;
});

const syncs = (s: FakeSocket) => s.sent.filter((m) => m.type === 'pipelineSync').length;

describe('LaunchPage pipelineSync retry cleanup (Req 6.4, 6.6)', () => {
  it('stops re-sending pipelineSync after unmount', () => {
    const { unmount } = render(
      <MotionProvider>
        <AgentProvider>
          <MemoryRouter initialEntries={['/launch']}>
            <LaunchProvider>
              <Routes>
                <Route path="/launch" element={<LaunchPage />} />
              </Routes>
            </LaunchProvider>
          </MemoryRouter>
        </AgentProvider>
      </MotionProvider>,
    );
    const socket = FakeSocket.last!;
    act(() => {
      socket.readyState = 1;
      socket.onopen?.();
    });

    const before = syncs(socket);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(syncs(socket)).toBeGreaterThan(before);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    const after = syncs(socket);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(syncs(socket)).toBe(after);
  });
});
