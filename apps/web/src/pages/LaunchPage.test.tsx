import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentToUi,
  LaunchPlan,
  PipelineNodeView,
  PreparationConfig,
  UiToAgent,
} from '@pmh/core';
import { AgentProvider } from '../agent/AgentProvider';
import { MotionProvider } from '../motion/MotionProvider';
import { LaunchProvider } from '../state/LaunchContext';
import { mouseDrop } from '../stages/launch/reorder';
import { LaunchPage } from './LaunchPage';

/** Socket that opens at once and lets the test push agent events. */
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

const PLAN: LaunchPlan = {
  name: 'nightowl',
  services: [
    { service: 'github', availability: 'available', willAttempt: true },
    { service: 'npm', availability: 'available', willAttempt: true },
  ],
  confirmed: true,
};
const PREP: PreparationConfig = {
  email: 'gmail',
  profile: { brandName: 'nightowl', birthDate: '2000-01-01' },
};

function node(
  nodeId: string,
  displayName: string,
  status: PipelineNodeView['status'],
): PipelineNodeView {
  return { nodeId, kind: 'service', displayName, viewKey: nodeId, status, detail: '' };
}

const NODES: PipelineNodeView[] = [
  node('email', 'Gmail', 'done'),
  node('github', 'GitHub', 'queued'),
  node('npm', 'npm', 'queued'),
  node('x', 'X', 'queued'),
];

const RealWebSocket = globalThis.WebSocket;
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(
    'pmh.launch.v1',
    JSON.stringify({
      handle: 'nightowl',
      description: '',
      results: {},
      plan: PLAN,
      preparation: PREP,
    }),
  );
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
  FakeSocket.last = null;
});

async function setup() {
  render(
    <MotionProvider>
      <AgentProvider>
        <MemoryRouter initialEntries={['/launch']}>
          <LaunchProvider>
            <Routes>
              <Route path="/launch" element={<LaunchPage />} />
              <Route path="/brand" element={<p>Brand stage</p>} />
            </Routes>
          </LaunchProvider>
        </MemoryRouter>
      </AgentProvider>
    </MotionProvider>,
  );
  await act(async () => {}); // let the socket open
  return FakeSocket.last!;
}

const reorders = (socket: FakeSocket) => socket.sent.filter((m) => m.type === 'pipelineReorder');
const liveRegion = () => document.querySelector('[role="status"][aria-live="polite"]')!;

describe('LaunchPage', () => {
  it('shows the ritual start before launch and sends launchPipeline', async () => {
    const socket = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Start launch' }));
    expect(socket.sent).toContainEqual({
      type: 'launchPipeline',
      handle: 'nightowl',
      preparation: PREP,
      services: ['github', 'npm'],
      domains: [],
    });
  });

  it('renders a PipelineNode per node from a pipeline event', async () => {
    const socket = await setup();
    socket.emit({ type: 'pipeline', nodes: NODES } as AgentToUi);
    const cards = document.querySelectorAll('[data-node-id]');
    expect(Array.from(cards, (c) => c.getAttribute('data-node-id'))).toEqual([
      'email',
      'github',
      'npm',
      'x',
    ]);
    expect(screen.getByRole('article', { name: /GitHub/ })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Pipeline progress' })).toHaveTextContent('/ 4 done');
  });

  it('shows the attention banner and announces when a node needs the user', async () => {
    const socket = await setup();
    socket.emit({ type: 'pipeline', nodes: NODES } as AgentToUi);
    expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull();

    socket.emit({
      type: 'pipelineNode',
      node: node('github', 'GitHub', 'needsHuman'),
    } as AgentToUi);
    const banner = screen.getByRole('region', { name: 'Needs attention' });
    expect(banner).toHaveTextContent('GitHub needs you');
    expect(within(banner).getByRole('button', { name: 'Take me there' })).toBeInTheDocument();
    expect(liveRegion().textContent).toContain('GitHub needs you');
  });

  it('keyboard reorder Space/ArrowDown/Space sends the same payload as mouseDrop', async () => {
    const socket = await setup();
    socket.emit({ type: 'pipeline', nodes: NODES } as AgentToUi);
    const grip = screen.getByRole('button', { name: 'Reorder GitHub' });
    grip.focus();
    fireEvent.keyDown(grip, { key: ' ' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder GitHub' }), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder GitHub' }), { key: ' ' });

    const sent = reorders(socket);
    expect(sent).toHaveLength(1);
    const expected = mouseDrop(NODES, 'github', 2).payload;
    expect(sent[0]).toEqual({ type: 'pipelineReorder', order: expected });
    expect(
      Array.from(document.querySelectorAll('[data-node-id]'), (c) =>
        c.getAttribute('data-node-id'),
      ),
    ).toEqual(['email', 'npm', 'github', 'x']);
  });

  it('Esc cancels a keyboard reorder, restores the order, and sends nothing', async () => {
    const socket = await setup();
    socket.emit({ type: 'pipeline', nodes: NODES } as AgentToUi);
    const grip = () => screen.getByRole('button', { name: 'Reorder GitHub' });
    fireEvent.keyDown(grip(), { key: ' ' });
    fireEvent.keyDown(grip(), { key: 'ArrowDown' });
    fireEvent.keyDown(grip(), { key: 'Escape' });

    expect(reorders(socket)).toHaveLength(0);
    expect(
      Array.from(document.querySelectorAll('[data-node-id]'), (c) =>
        c.getAttribute('data-node-id'),
      ),
    ).toEqual(['email', 'github', 'npm', 'x']);
  });

  it('shows the completion CTA when all nodes are done and navigates to /brand', async () => {
    const socket = await setup();
    socket.emit({
      type: 'pipeline',
      nodes: NODES.map((n) => ({ ...n, status: 'done' as const })),
    } as AgentToUi);
    expect(screen.getByRole('heading', { name: 'The circle is complete' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Brand/ }));
    expect(screen.getByText('Brand stage')).toBeInTheDocument();
  });
});
