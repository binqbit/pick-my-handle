import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentToUi, UiToAgent } from '@pmh/core';
import { AgentProvider } from '../agent/AgentProvider';
import { ChatDrawer } from './ChatDrawer';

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
    this.onmessage?.({ data: JSON.stringify(e) } as MessageEvent);
  }
}

const RealWebSocket = globalThis.WebSocket;
beforeEach(() => {
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
  FakeSocket.last = null;
});

async function setup() {
  const user = userEvent.setup();
  render(
    <AgentProvider>
      <ChatDrawer />
      <button type="button">After drawer</button>
    </AgentProvider>,
  );
  await act(async () => {}); // let the socket open
  return {
    user,
    socket: FakeSocket.last!,
    launcher: screen.getByRole('button', { name: /^Agent chat/ }),
  };
}

function status(socket: FakeSocket, text: string) {
  act(() =>
    socket.emit({ type: 'agentMessage', role: 'status', text, at: Date.now() } as AgentToUi),
  );
}

async function askAndReply(
  user: ReturnType<typeof userEvent.setup>,
  socket: FakeSocket,
  q: string,
  a: string,
) {
  await user.type(screen.getByLabelText('Ask the agent'), `${q}{Enter}`);
  const req = socket.sent.at(-1) as Extract<UiToAgent, { type: 'agentChat' }>;
  expect(req).toMatchObject({ type: 'agentChat', text: q });
  act(() =>
    socket.emit({
      type: 'agentMessage',
      role: 'reply',
      requestId: req.requestId,
      text: a,
      at: Date.now(),
    } as AgentToUi),
  );
}

describe('ChatDrawer', () => {
  it('is a non-modal complementary landmark with a polite log', async () => {
    const { user, launcher } = await setup();
    expect(screen.queryByRole('complementary')).toBeNull();
    await user.click(launcher);
    const drawer = screen.getByRole('complementary', { name: 'Agent chat' });
    expect(drawer).not.toHaveAttribute('aria-modal');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    const log = within(drawer).getByRole('log');
    expect(log).toHaveAttribute('aria-live', 'polite');
    expect(launcher).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not trap Tab inside the open drawer', async () => {
    const { user, launcher } = await setup();
    await user.click(launcher);
    const drawer = screen.getByRole('complementary');
    await user.type(within(drawer).getByLabelText('Ask the agent'), 'hello');
    await user.tab(); // Send
    expect(drawer).toContainElement(document.activeElement as HTMLElement);
    await user.tab(); // leaves the drawer
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After drawer' }));
  });

  it('closes on Esc and returns focus to the launcher', async () => {
    const { user, launcher } = await setup();
    await user.click(launcher);
    const input = screen.getByLabelText('Ask the agent');
    input.focus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.activeElement).toBe(launcher);
    expect(launcher).toHaveAttribute('aria-expanded', 'false');
  });

  it('types out only the newest agent reply; history renders plainly', async () => {
    const { user, socket, launcher } = await setup();
    await user.click(launcher);
    await askAndReply(user, socket, 'first?', 'One reply');
    await askAndReply(user, socket, 'second?', 'Two reply');

    const log = screen.getByRole('log');
    const typed = log.querySelectorAll('.ui-chat__typed');
    expect(typed).toHaveLength(1);
    expect(typed[0]).toHaveTextContent('Two reply');
    expect(log).toHaveTextContent('One reply');

    // Reopening shows history without any typewriter.
    await user.click(launcher);
    await user.click(launcher);
    expect(screen.getByRole('log').querySelectorAll('.ui-chat__typed')).toHaveLength(0);
    expect(screen.getByRole('log')).toHaveTextContent('Two reply');
  });

  it('counts agent messages received while closed and resets on open', async () => {
    const { user, socket, launcher } = await setup();
    expect(screen.queryByTestId('chat-unread')).toBeNull();
    status(socket, 'Opened github.com');
    status(socket, 'Filling the form');
    expect(screen.getByTestId('chat-unread')).toHaveTextContent('2');
    expect(launcher).toHaveAccessibleName('Agent chat, 2 unread');

    await user.click(launcher);
    expect(screen.queryByTestId('chat-unread')).toBeNull();
    status(socket, 'Waiting for captcha');
    expect(screen.queryByTestId('chat-unread')).toBeNull();
    expect(screen.getByRole('log')).toHaveTextContent('Waiting for captcha');
  });
});
