import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MotionProvider, useMotion } from './MotionProvider.js';
import { UI_PREFS_KEY } from './prefs.js';

function Probe() {
  const m = useMotion();
  return (
    <div>
      <span data-testid="state">{`${m.userOverride}|${m.reduced}|${m.fxQuality}|${m.effectiveFx}`}</span>
      <button onClick={() => m.setOverride('reduce')}>reduce</button>
      <button onClick={() => m.setFxQuality('medium')}>medium</button>
    </div>
  );
}

describe('MotionProvider', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('defaults to system/high and sets data-motion from the OS (no-preference → full)', () => {
    render(
      <MotionProvider>
        <Probe />
      </MotionProvider>,
    );
    expect(screen.getByTestId('state').textContent).toBe('system|false|high|high');
    expect(document.documentElement.dataset.motion).toBe('full');
  });

  it('falls back to defaults on corrupt stored prefs', () => {
    localStorage.setItem(UI_PREFS_KEY, '{not json');
    render(
      <MotionProvider>
        <Probe />
      </MotionProvider>,
    );
    expect(screen.getByTestId('state').textContent).toBe('system|false|high|high');
  });

  it('persists choices, reduces motion, and caps effective fx without changing the stored value', () => {
    render(
      <MotionProvider>
        <Probe />
      </MotionProvider>,
    );
    act(() => screen.getByText('medium').click());
    act(() => screen.getByText('reduce').click());

    expect(screen.getByTestId('state').textContent).toBe('reduce|true|medium|low');
    expect(document.documentElement.dataset.motion).toBe('reduce');
    expect(JSON.parse(localStorage.getItem(UI_PREFS_KEY) ?? 'null')).toEqual({
      userOverride: 'reduce',
      fxQuality: 'medium',
    });
  });
});
