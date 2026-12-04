import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentToUi, LaunchPlan, PipelineNodeView, UiToAgent } from '@pmh/core';
import { AgentProvider } from '../agent/AgentProvider';
import { MotionProvider } from '../motion/MotionProvider';
import { AccountStatusProvider } from '../state/AccountStatusContext';
import { BrandDraftProvider } from '../state/BrandDraftContext';
import { LaunchProvider } from '../state/LaunchContext';
import { PipelineStatusProvider } from '../state/PipelineStatusContext';
import { BrandPage } from './BrandPage';

// jsdom has no canvas: the PNG rasterization is the only part replaced.
vi.mock('../stages/brand/avatar.js', async (orig) => {
  const real = await orig<typeof import('../stages/brand/avatar.js')>();
  return {
    ...real,
    rasterizeAvatar: vi.fn(async () => ({
      mime: 'image/png',
      dataBase64: 'AAAA',
      source: 'generated',
    })),
  };
});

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
  services: [{ service: 'github', availability: 'available', willAttempt: true }],
  confirmed: true,
};

function node(
  nodeId: string,
  displayName: string,
  status: PipelineNodeView['status'],
): PipelineNodeView {
  return { nodeId, kind: 'service', displayName, viewKey: nodeId, status, detail: '' };
}

const RealWebSocket = globalThis.WebSocket;
const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(
    'pmh.launch.v1',
    JSON.stringify({
      handle: 'nightowl',
      description: '',
      results: {},
      plan: PLAN,
      preparation: null,
    }),
  );
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  let n = 0;
  createObjectURL.mockImplementation(() => `blob:mock-${++n}`);
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});
afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
  FakeSocket.last = null;
  createObjectURL.mockReset();
  revokeObjectURL.mockReset();
});

async function setup(
  nodes: PipelineNodeView[] = [node('github', 'GitHub', 'done'), node('npm', 'npm', 'done')],
) {
  render(
    <MotionProvider>
      <AgentProvider>
        <MemoryRouter initialEntries={['/brand']}>
          <PipelineStatusProvider>
            <AccountStatusProvider>
              <BrandDraftProvider>
                <LaunchProvider>
                  <Routes>
                    <Route path="/brand" element={<BrandPage />} />
                    <Route path="/launch" element={<p>Launch stage</p>} />
                  </Routes>
                </LaunchProvider>
              </BrandDraftProvider>
            </AccountStatusProvider>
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

const startBtn = () => screen.getByRole('button', { name: 'Запустити Brand setup' });
const fillDescription = (text = 'Нічна сова — студія нічних ідей') =>
  fireEvent.change(screen.getByLabelText('Опис'), { target: { value: text } });
const startMsgs = (s: FakeSocket) => s.sent.filter((m) => m.type === 'startBrandSetup');

describe('BrandPage', () => {
  it('shows the locked state with a link to /launch when no account is done', async () => {
    await setup([node('github', 'GitHub', 'working')]);
    expect(screen.getByText('Locked')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Перейти до реєстрації' }));
    expect(screen.getByText('Launch stage')).toBeInTheDocument();
  });

  it('sends pipelineSync on mount and never starts a run by itself', async () => {
    const socket = await setup();
    expect(socket.sent.some((m) => m.type === 'pipelineSync')).toBe(true);
    expect(startMsgs(socket)).toHaveLength(0);
  });

  it('renders the form and one checkbox per done account', async () => {
    await setup();
    expect(screen.getByLabelText('Опис')).toBeInTheDocument();
    expect(screen.getByLabelText(/Посилання/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'GitHub' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'npm' })).toBeChecked();
  });

  it('keeps start disabled and links the description error for invalid input', async () => {
    await setup();
    fillDescription('x'.repeat(501));
    const field = screen.getByLabelText('Опис');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(field.getAttribute('aria-describedby')!)).toHaveTextContent(
      /задовгий/,
    );
    expect(startBtn()).toBeDisabled();
  });

  it('flags a disallowed link next to the links field', async () => {
    await setup();
    fillDescription();
    fireEvent.change(screen.getByLabelText(/Посилання/), {
      target: { value: 'ftp://example.com' },
    });
    expect(screen.getByLabelText(/Посилання/)).toHaveAttribute('aria-invalid', 'true');
    expect(startBtn()).toBeDisabled();
  });

  it('requires avatar approval, and a change resets it', async () => {
    await setup();
    fillDescription();
    fireEvent.click(screen.getByLabelText('Згенерувати'));
    const approve = await screen.findByRole('checkbox', { name: /Схвалюю цей аватар/ });
    await waitFor(() => expect(approve).toBeEnabled());
    expect(startBtn()).toBeDisabled();
    fireEvent.click(approve);
    expect(approve).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Інший варіант' }));
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /Схвалюю цей аватар/ })).not.toBeChecked(),
    );
  });

  it('disables start and warns when the agent is offline, but the form stays editable', async () => {
    await setup();
    // flip the shared connection offline
    act(() => FakeSocket.last!.onclose?.());
    fillDescription();
    fireEvent.click(screen.getByLabelText('Без аватара'));
    expect(screen.getByRole('alert')).toHaveTextContent(/Агент не підключений/);
    expect(screen.getByLabelText('Опис')).toBeEnabled();
    expect(startBtn()).toBeDisabled();
  });

  it('sends startBrandSetup for selected accounts with valid input', async () => {
    const socket = await setup();
    fillDescription();
    fireEvent.click(screen.getByRole('checkbox', { name: 'npm' }));
    fireEvent.click(screen.getByLabelText('Без аватара'));
    await waitFor(() => expect(startBtn()).toBeEnabled());
    fireEvent.click(startBtn());
    const [msg] = startMsgs(socket);
    expect(msg).toMatchObject({
      type: 'startBrandSetup',
      handle: 'nightowl',
      viewKeys: ['github'],
      brand: { description: 'Нічна сова — студія нічних ідей' },
    });
    expect((msg as { brand: { avatar?: unknown } }).brand.avatar).toBeUndefined();
  });

  it('shows status and current action on cards, and sends userCompleted / abort', async () => {
    const socket = await setup();
    socket.emit({
      type: 'currentAction',
      taskId: 'brand:github',
      service: 'github',
      description: 'Заповнюю профіль',
    });
    socket.emit({
      type: 'status',
      service: 'github',
      kind: 'brandSetup',
      value: 'needsHuman',
      source: { kind: 'platform', via: 'browser' },
    });
    socket.emit({
      type: 'needsHuman',
      taskId: 'brand:github',
      reason: 'credentials',
      instructions: 'Увійдіть у live view',
    });
    expect(screen.getByText('Заповнюю профіль')).toBeInTheDocument();
    expect(screen.getByText('Потрібна ваша участь')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Зупинити' }));
    expect(socket.sent).toContainEqual({ type: 'abort', taskId: 'brand:github' });
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
    expect(socket.sent).toContainEqual({ type: 'userCompleted', taskId: 'brand:github' });
  });

  it('allows a re-run for a failed account only', async () => {
    const socket = await setup();
    fillDescription();
    fireEvent.click(screen.getByLabelText('Без аватара'));
    socket.emit({
      type: 'status',
      service: 'github',
      kind: 'brandSetup',
      value: 'failed',
      source: { kind: 'platform', via: 'browser' },
    });
    const retry = screen.getByRole('button', { name: 'Повторити' });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    expect(startMsgs(socket).at(-1)).toMatchObject({ viewKeys: ['github'] });
    expect(screen.getAllByRole('button', { name: 'Повторити' })).toHaveLength(1);
  });

  it('revokes the previous object URL when a custom avatar is replaced', async () => {
    await setup();
    fireEvent.click(screen.getByLabelText('Завантажити'));
    const input = await screen.findByLabelText(/Файл PNG або JPEG/);
    const png = (name: string) =>
      new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });
    fireEvent.change(input, { target: { files: [png('a.png')] } });
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    expect(revokeObjectURL).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { files: [png('b.png')] } });
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');
  });

  it('rejects an unsupported avatar file with an announced error', async () => {
    await setup();
    fireEvent.click(screen.getByLabelText('Завантажити'));
    const input = await screen.findByLabelText(/Файл PNG або JPEG/);
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'a.gif', { type: 'image/gif' })] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/PNG або JPEG/);
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});
