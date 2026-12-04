import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LaunchProvider } from '../state/LaunchContext';
import { JOURNEY_COMPACT_QUERY, Journey } from './Journey';

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

function renderAt(path: string, onNavigate?: (to: string) => void) {
  return render(
    <LaunchProvider>
      <MemoryRouter initialEntries={[path]}>
        <Journey onNavigate={onNavigate} />
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </LaunchProvider>,
  );
}

function setCompact(compact: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: compact && query === JOURNEY_COMPACT_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  localStorage.clear();
  setCompact(false);
});
afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.useRealTimers();
});

describe('Journey (wide)', () => {
  it('is the "Launch stages" nav with one aria-current="step" on the active stage', () => {
    renderAt('/prepare');
    const nav = screen.getByRole('navigation', { name: 'Launch stages' });
    const links = within(nav).getAllByRole('link');
    expect(links).toHaveLength(7);
    const current = links.filter((l) => l.getAttribute('aria-current') === 'step');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent('Prepare');
    expect(current[0]).toHaveAttribute('data-status', 'current');
    expect(nav.style.getPropertyValue('--journey-ix')).toBe('2');
  });

  it('marks stages locked from launch state and names the missing prerequisite on activation, still navigating', () => {
    renderAt('/');
    const plan = screen.getByRole('link', { name: /Plan/ });
    expect(plan).toHaveAttribute('data-status', 'locked');
    fireEvent.click(plan);
    const nav = screen.getByRole('navigation', { name: 'Launch stages' });
    expect(within(nav).getByRole('status')).toHaveTextContent(
      'Plan is locked. Search for a handle first.',
    );
    expect(screen.getByTestId('where')).toHaveTextContent('/plan');
  });

  it('routes activation through onNavigate when given', () => {
    const onNavigate = vi.fn();
    renderAt('/', onNavigate);
    fireEvent.click(screen.getByRole('link', { name: /Registry/ }));
    expect(onNavigate).toHaveBeenCalledWith('/registry');
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });
});

describe('Journey (compact)', () => {
  it('shows "Step X of 7" and opens a bottom sheet that closes on select', () => {
    setCompact(true);
    renderAt('/launch');
    const trigger = screen.getByRole('button', { name: /Step 4 of 7: Register/ });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(trigger);
    const sheet = screen.getByRole('dialog', { name: 'Launch stages' });
    const items = within(sheet).getAllByRole('link');
    expect(items).toHaveLength(7);
    expect(within(sheet).getByRole('link', { name: /Register.*Current stage/ })).toHaveAttribute(
      'aria-current',
      'step',
    );
    fireEvent.click(within(sheet).getByRole('link', { name: /Search/ }));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });

  it('closes the sheet on Escape and returns focus to the indicator', () => {
    setCompact(true);
    renderAt('/');
    const trigger = screen.getByRole('button', { name: /Step 1 of 7: Search/ });
    fireEvent.click(trigger);
    const sheet = screen.getByRole('dialog');
    act(() => {
      fireEvent.keyDown(sheet, { key: 'Escape' });
    });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });
});
