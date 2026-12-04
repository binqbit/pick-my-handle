import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SearchPage } from './SearchPage';
import { AgentProvider } from '../agent/AgentProvider';
import { MotionProvider } from '../motion/MotionProvider';
import { LaunchProvider } from '../state/LaunchContext';
import { EXAMPLE_PROMPTS } from '../stages/search/Candle';

/** Offline socket: never opens, so the agent falls back to local mock checks. */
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
});

function renderSearch() {
  return render(
    <MotionProvider>
      <MemoryRouter initialEntries={['/']}>
        <AgentProvider>
          <LaunchProvider>
            <SearchPage />
          </LaunchProvider>
        </AgentProvider>
      </MemoryRouter>
    </MotionProvider>,
  );
}

describe('SearchPage hero', () => {
  it('shows the Display title, 3–6 example prompts, and a focusable input', () => {
    const { container } = renderSearch();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Summon your handle');

    const prompts = container.querySelectorAll('.search-prompts__item');
    expect(prompts.length).toBeGreaterThanOrEqual(3);
    expect(prompts.length).toBeLessThanOrEqual(6);
    expect(prompts.length).toBe(EXAMPLE_PROMPTS.length);

    const input = screen.getByRole('textbox', { name: /handle, brand name, or description/i });
    input.focus();
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'nightowl' } });
    expect(input).toHaveValue('nightowl');
  });

  it('starts in the full hero and compresses to the compact bar on submit', async () => {
    const { container } = renderSearch();
    const hero = container.querySelector('.search-hero')!;
    expect(hero).toHaveAttribute('data-mode', 'hero');

    const input = screen.getByRole('textbox', { name: /handle, brand name, or description/i });
    fireEvent.change(input, { target: { value: 'nightowl' } });
    // A username submit runs the local mock checks and compresses the hero.
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    await waitFor(() =>
      expect(container.querySelector('.search-hero')).toHaveAttribute('data-mode', 'compact'),
    );
    // Results stream in and the verdict appears.
    await waitFor(() => expect(container.querySelector('.search-grid')).not.toBeNull());
  });

  it('filtering hides cards without re-adding the entrance class', async () => {
    const { container } = renderSearch();
    const input = screen.getByRole('textbox', { name: /handle, brand name, or description/i });
    fireEvent.change(input, { target: { value: 'nightowl' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    // Wait for cards to arrive, then let them mark themselves entered (rAF).
    await waitFor(() =>
      expect(container.querySelectorAll('.search-grid__cell').length).toBeGreaterThan(0),
    );
    await waitFor(() =>
      expect(container.querySelectorAll('.search-grid__cell[data-entered]').length).toBeGreaterThan(
        0,
      ),
    );

    const enteredBefore = container.querySelectorAll('.search-grid__cell[data-entered]').length;

    // Change the filter via a VerdictBar chip. "Taken" is always present offline.
    const verdict = container.querySelector('.ui-verdict')!;
    const takenChip = within(verdict as HTMLElement).getByRole('button', { name: /Taken/ });
    await act(async () => {
      fireEvent.click(takenChip);
    });

    // Some cells are now hidden, and the previously-entered cells stay marked
    // entered (so their SpiritCard entrance is not replayed).
    await waitFor(() =>
      expect(container.querySelectorAll('.search-grid__cell[data-hidden]').length).toBeGreaterThan(
        0,
      ),
    );
    expect(
      container.querySelectorAll('.search-grid__cell[data-entered]').length,
    ).toBeGreaterThanOrEqual(enteredBefore);
  });
});
