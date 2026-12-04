import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentToUi, PipelineNodeView, UiToAgent } from '@pmh/core';
import { AgentProvider } from '../agent/AgentProvider';
import { MotionProvider } from '../motion/MotionProvider';
import { PipelineStatusProvider } from '../state/PipelineStatusContext';
import { SecurityChecklistProvider } from '../state/SecurityChecklistContext';
import { SecurityPage } from './SecurityPage';

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: UiToAgent[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw) as UiToAgent);
  }
  close() {}
  emit(e: AgentToUi) {
    act(() => this.onmessage?.({ data: JSON.stringify(e) } as MessageEvent));
  }
}

const node = (
  nodeId: string,
  kind: PipelineNodeView['kind'],
  displayName: string,
  status: PipelineNodeView['status'] = 'done',
): PipelineNodeView => ({ nodeId, kind, displayName, viewKey: nodeId, status, detail: '' });

const RealWebSocket = globalThis.WebSocket;
beforeEach(() => {
  localStorage.clear();
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
  FakeSocket.last = null;
});

async function setup(nodes: PipelineNodeView[]) {
  render(
    <MotionProvider>
      <AgentProvider>
        <MemoryRouter initialEntries={['/security']}>
          <PipelineStatusProvider>
            <SecurityChecklistProvider>
              <Routes>
                <Route path="/security" element={<SecurityPage />} />
                <Route path="/launch" element={<p>Launch stage</p>} />
              </Routes>
            </SecurityChecklistProvider>
          </PipelineStatusProvider>
        </MemoryRouter>
      </AgentProvider>
    </MotionProvider>,
  );
  await act(async () => {});
  const socket = FakeSocket.last!;
  socket.emit({ type: 'pipeline', nodes });
  return socket;
}

const NODES = [
  node('foundation:email', 'email', 'E-mail'),
  node('foundation:registrar', 'registrar', 'Реєстратор'),
  node('github', 'service', 'GitHub'),
  node('npm', 'service', 'npm', 'failed'),
];

describe('SecurityPage', () => {
  it('shows the locked state when no node is done', async () => {
    await setup([node('github', 'service', 'GitHub', 'working')]);
    expect(screen.getByText('Register accounts first')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to registration' })).toBeInTheDocument();
  });

  it('renders a checklist card for every done account, including e-mail and registrar', async () => {
    await setup(NODES);
    for (const name of ['E-mail', 'Реєстратор', 'GitHub']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    expect(screen.queryByRole('heading', { level: 2, name: 'npm' })).toBeNull();
    expect(screen.getAllByText('0 of 5')).toHaveLength(3);
  });

  it('persists marks, updates progress and announces it in a live region', async () => {
    await setup(NODES);
    const card = screen.getByRole('heading', { level: 2, name: 'GitHub' }).closest('li')!;
    const box = within(card).getByRole('checkbox', { name: /Enable two-factor authentication/ });
    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(within(card).getByText('1 of 5')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Progress 1 of 5');
    expect(JSON.parse(localStorage.getItem('pmh.security.v1')!).github.twoFactor).toBe(true);
  });

  it('opens settings links in a new tab safely', async () => {
    await setup(NODES);
    const link = screen.getByRole('link', { name: 'Open security settings' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('never sends anything to the agent and exposes keyboard-operable checkboxes', async () => {
    const socket = await setup(NODES);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.length).toBe(15);
    for (const b of boxes) expect(b).toHaveAccessibleName();
    boxes[0]!.focus();
    expect(boxes[0]).toHaveFocus();
    expect(socket.sent).toEqual([]);
  });
});
