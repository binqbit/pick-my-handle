import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { AgentProvider } from './agent/AgentProvider';
import { MotionProvider } from './motion/MotionProvider';
import { STAGES } from './stages/stages';
import { LaunchProvider } from './state/LaunchContext';

/** Offline socket: never opens, so the agent stays "connecting". */
class SilentSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send() {}
  close() {}
}

const RealWebSocket = globalThis.WebSocket;

beforeEach(() => {
  localStorage.clear();
  globalThis.WebSocket = SilentSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
  delete document.documentElement.dataset.stage;
});

/** Exposes the router's `navigate` so a test can reach routes the Journey doesn't link to. */
function CaptureNavigate({ onReady }: { onReady: (navigate: NavigateFunction) => void }) {
  onReady(useNavigate());
  return null;
}

function renderApp(path: string, onNavigate?: (navigate: NavigateFunction) => void) {
  return render(
    <MotionProvider>
      <MemoryRouter initialEntries={[path]}>
        <AgentProvider>
          <LaunchProvider>
            <App />
            {onNavigate && <CaptureNavigate onReady={onNavigate} />}
          </LaunchProvider>
        </AgentProvider>
      </MemoryRouter>
    </MotionProvider>,
  );
}

describe('AppShell', () => {
  it.each(STAGES.map((s) => [s.to, s.id] as const))(
    'renders %s and sets data-stage=%s',
    async (to, id) => {
      renderApp(to);
      const main = screen.getByRole('main');
      expect(main).toHaveAttribute('id', 'main');
      await waitFor(() => expect(main.querySelector('h1, h2')).not.toBeNull());
      expect(document.documentElement.dataset.stage).toBe(id);
    },
  );

  it('has the skip link first, one stage nav, and no header stage links', () => {
    renderApp('/');
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    const firstFocusable = document.querySelector<HTMLElement>(
      'a[href], button, input, [tabindex]:not([tabindex="-1"])',
    );
    expect(firstFocusable).toBe(skip);
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    const header = document.querySelector<HTMLElement>('.ui-header')!;
    expect(within(header).queryAllByRole('link')).toHaveLength(0);
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();

    fireEvent.click(skip);
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('does not move focus on first load, then focuses the h1 and announces the stage on navigation', async () => {
    renderApp('/');
    const status = document.querySelector('.shell__sr')!;
    expect(status).toHaveTextContent('');
    expect(document.activeElement).toBe(document.body);

    // Registry is a lazy chunk, so its h1 appears after the Suspense fallback.
    const nav = screen.getByRole('navigation', { name: 'Launch stages' });
    act(() => {
      fireEvent.click(within(nav).getByRole('link', { name: /Registry/ }));
    });

    await waitFor(() => expect(status).toHaveTextContent('Registry stage'));
    const h1 = await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(h1));
    expect(h1).toHaveAttribute('tabindex', '-1');
    expect(document.documentElement.dataset.stage).toBe('registry');
  });

  it('falls back to focusing main when the page has no h1', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let navigate: NavigateFunction | undefined;
      renderApp('/', (n) => (navigate = n));
      // An unmatched route renders no page, so there is no h1 to focus.
      act(() => {
        navigate!('/nowhere');
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(screen.getByRole('main').querySelector('h1')).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
      expect(document.querySelector('.shell__sr')).toHaveTextContent('Search stage');
    } finally {
      vi.useRealTimers();
    }
  });
});
