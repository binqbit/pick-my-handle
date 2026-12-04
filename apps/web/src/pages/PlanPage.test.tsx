import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AvailabilityResult, LaunchPlan } from '@pmh/core';
import { PlanPage } from './PlanPage';
import { AgentProvider } from '../agent/AgentProvider';
import { MotionProvider } from '../motion/MotionProvider';
import { LaunchProvider } from '../state/LaunchContext';

/** Offline socket: never opens, so the page ranks deterministically. */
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
const STORAGE_KEY = 'pmh.launch.v1';

function result(service: string, state: AvailabilityResult['state']): AvailabilityResult {
  return { service, name: 'nightowl', state, source: { kind: 'test' }, checkedAt: 0 };
}

function seed(handle = 'nightowl') {
  const results: Record<string, AvailabilityResult> = {
    github: result('github', 'available'),
    'domain:com': result('domain:com', 'available'),
  };
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ handle, description: '', results, plan: null, preparation: null }),
  );
}

function storedPlan(): LaunchPlan | null {
  return (
    (JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as { plan?: LaunchPlan | null }).plan ??
    null
  );
}

beforeEach(() => {
  localStorage.clear();
  globalThis.WebSocket = SilentSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
});

function renderPlan() {
  return render(
    <MotionProvider>
      <MemoryRouter initialEntries={['/plan']}>
        <AgentProvider>
          <LaunchProvider>
            <Routes>
              <Route path="/plan" element={<PlanPage />} />
              <Route path="/prepare" element={<h1>Prepare page</h1>} />
              <Route path="/" element={<h1>Search page</h1>} />
            </Routes>
          </LaunchProvider>
        </AgentProvider>
      </MemoryRouter>
    </MotionProvider>,
  );
}

describe('PlanPage', () => {
  it('shows the locked state with a CTA to search when there is no search', async () => {
    const user = userEvent.setup();
    renderPlan();
    expect(screen.getByRole('heading', { level: 1, name: 'No search yet' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /go to search/i }));
    expect(screen.getByRole('heading', { name: 'Search page' })).toBeInTheDocument();
  });

  it('"Confirm plan" is reachable by Tab and one Enter sets plan.confirmed', async () => {
    seed();
    const user = userEvent.setup();
    renderPlan();
    const confirm = await screen.findByRole('button', { name: 'Confirm plan' });

    // Tab forward until the Confirm plan button has focus.
    for (let i = 0; i < 60 && document.activeElement !== confirm; i++) await user.tab();
    expect(confirm).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(storedPlan()?.confirmed).toBe(true);
    expect(screen.getByText('Plan sealed')).toBeInTheDocument();
  });

  it('keeps the proceed CTA unavailable until the plan is sealed', async () => {
    seed();
    const user = userEvent.setup();
    renderPlan();
    const cta = await screen.findByRole('button', { name: /continue to prepare/i });
    expect(cta).toHaveAttribute('aria-disabled', 'true');

    await user.click(cta);
    expect(screen.queryByRole('heading', { name: 'Prepare page' })).toBeNull();
    expect(storedPlan()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Confirm plan' }));
    const ready = screen.getByRole('button', { name: /continue to prepare/i });
    expect(ready).not.toHaveAttribute('aria-disabled');
    await user.click(ready);
    expect(screen.getByRole('heading', { name: 'Prepare page' })).toBeInTheDocument();
  });

  it('breaking the seal sets confirmed false and keeps mode and toggles', async () => {
    seed();
    const user = userEvent.setup();
    renderPlan();

    const modes = await screen.findByRole('radiogroup', { name: 'Coverage mode' });
    await user.click(within(modes).getByRole('radio', { name: /all supported/i }));
    const domainSwitch = screen.getByRole('switch', { name: 'Include nightowl.com' });
    expect(domainSwitch).toHaveAttribute('aria-checked', 'true');
    await user.click(domainSwitch);
    expect(domainSwitch).toHaveAttribute('aria-checked', 'false');

    await user.click(screen.getByRole('button', { name: 'Confirm plan' }));
    const sealed = storedPlan()!;
    expect(sealed.confirmed).toBe(true);

    await user.click(screen.getByRole('button', { name: /break the seal/i }));
    const broken = storedPlan()!;
    expect(broken.confirmed).toBe(false);
    expect(broken.name).toBe(sealed.name);
    expect(broken.services).toEqual(sealed.services);

    expect(within(modes).getByRole('radio', { name: /all supported/i })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('switch', { name: 'Include nightowl.com' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByRole('button', { name: 'Confirm plan' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /continue to prepare/i })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
  });
});
