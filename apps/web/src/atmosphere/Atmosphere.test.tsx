import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionProvider } from '../motion/MotionProvider.js';
import { UI_PREFS_KEY, type UiPrefs } from '../motion/prefs.js';
import { STAGES } from '../stages/stages.js';
import { Atmosphere, type EngineLoader } from './Atmosphere.js';
import {
  BAT_MAX_DELAY_MS,
  BAT_MIN_DELAY_MS,
  PARALLAX_CAP_PX,
  POINTER_PARALLAX_PX,
  afterFirstPaint,
  isPipelineActive,
  nextBatDelayMs,
  parallaxOffset,
} from './scene.js';

const search = STAGES[0]!;

function setPrefs(prefs: Partial<UiPrefs>) {
  localStorage.setItem(
    UI_PREFS_KEY,
    JSON.stringify({ userOverride: 'system', fxQuality: 'high', ...prefs }),
  );
}

/** Captures the "after first paint" callback so tests decide when paint happens. */
function manualSchedule() {
  const pending: Array<() => void> = [];
  const schedule = vi.fn((cb: () => void) => {
    pending.push(cb);
    return () => {
      const i = pending.indexOf(cb);
      if (i !== -1) pending.splice(i, 1);
    };
  });
  const paint = () => {
    for (const cb of pending.splice(0)) cb();
  };
  return { schedule, paint };
}

function renderAtmosphere(loadEngine: EngineLoader, schedule: (cb: () => void) => () => void) {
  return render(
    <MotionProvider>
      <Atmosphere
        stage={search}
        agentStatus="online"
        pipelineActive={false}
        loadEngine={loadEngine}
        schedule={schedule}
      />
    </MotionProvider>,
  );
}

function expectGradientLayers(root: HTMLElement) {
  expect(root).toHaveAttribute('aria-hidden', 'true');
  expect(root.querySelector('.atmo__sky')).not.toBeNull();
  expect(root.querySelector('.atmo__tint[data-active]')).not.toBeNull();
  expect(root.querySelector('.atmo__moon')).not.toBeNull();
  expect(root.querySelectorAll('.atmo__fog')).toHaveLength(2);
  expect(root.querySelectorAll('.atmo__depth svg')).toHaveLength(3);
}

describe('Atmosphere', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('with fx off renders no canvas, keeps the CSS layers, and never loads the engine', () => {
    setPrefs({ fxQuality: 'off' });
    const loader = vi.fn<EngineLoader>();
    const { schedule, paint } = manualSchedule();
    renderAtmosphere(loader, schedule);
    act(() => paint());

    const root = screen.getByTestId('atmosphere');
    expect(root.querySelector('canvas')).toBeNull();
    expect(root).toHaveAttribute('data-canvas', 'off');
    expectGradientLayers(root);
    expect(loader).not.toHaveBeenCalled();
  });

  it('under reduced motion renders a static scene with no canvas and no engine', () => {
    setPrefs({ userOverride: 'reduce' });
    const loader = vi.fn<EngineLoader>();
    const { schedule, paint } = manualSchedule();
    renderAtmosphere(loader, schedule);
    act(() => paint());

    const root = screen.getByTestId('atmosphere');
    expect(root.querySelector('canvas')).toBeNull();
    expectGradientLayers(root);
    expect(root.querySelector('.atmo__bat')).toBeNull();
    expect(loader).not.toHaveBeenCalled();
  });

  it('does not import the engine before first paint', async () => {
    const create = vi.fn(() => ({
      setMood: vi.fn(),
      setFxTier: vi.fn(),
      destroy: vi.fn(),
      tier: 0 as const,
      adaptiveTier: 0 as const,
      frameWindow: [],
      running: true,
    }));
    const loader = vi.fn<EngineLoader>(async () => ({ createAtmosphereEngine: create }));
    const { schedule, paint } = manualSchedule();
    renderAtmosphere(loader, schedule);

    const root = screen.getByTestId('atmosphere');
    expect(root.querySelector('canvas')).not.toBeNull();
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(loader).not.toHaveBeenCalled();

    await act(async () => paint());
    expect(loader).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      root.querySelector('canvas'),
      expect.objectContaining({ fx: 'high' }),
    );
  });

  it('hides the canvas but keeps the CSS layers when the canvas context is unavailable', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const { schedule, paint } = manualSchedule();
    renderAtmosphere(() => import('./engine.js'), schedule);

    await act(async () => paint());
    const root = screen.getByTestId('atmosphere');
    await vi.waitFor(() => expect(root).toHaveAttribute('data-canvas', 'failed'));
    const canvas = root.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas).not.toBeVisible();
    expectGradientLayers(root);
  });

  it('hides the canvas when the engine module fails to load', async () => {
    const { schedule, paint } = manualSchedule();
    renderAtmosphere(() => Promise.reject(new Error('chunk failed')), schedule);

    await act(async () => paint());
    const root = screen.getByTestId('atmosphere');
    await vi.waitFor(() => expect(root).toHaveAttribute('data-canvas', 'failed'));
    expect(root.querySelector('canvas')).toHaveAttribute('hidden');
    expectGradientLayers(root);
  });
});

describe('afterFirstPaint', () => {
  it('runs only after a frame, a task, and an idle callback', () => {
    const order: string[] = [];
    let rafCb: (() => void) | null = null;
    let timeoutCb: (() => void) | null = null;
    let idleCb: (() => void) | null = null;
    const win = {
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        rafCb = () => cb(0);
        return 1;
      },
      cancelAnimationFrame: () => {},
      setTimeout: (cb: () => void) => {
        timeoutCb = cb;
        return 2;
      },
      clearTimeout: () => {},
      requestIdleCallback: (cb: IdleRequestCallback, opts?: IdleRequestOptions) => {
        order.push(`idle:${opts?.timeout}`);
        idleCb = () => cb({ didTimeout: false, timeRemaining: () => 10 });
        return 3;
      },
      cancelIdleCallback: () => {},
    } as unknown as Window;

    const cb = vi.fn();
    afterFirstPaint(cb, win);
    expect(cb).not.toHaveBeenCalled();
    rafCb!();
    expect(cb).not.toHaveBeenCalled();
    timeoutCb!();
    expect(cb).not.toHaveBeenCalled();
    expect(order).toEqual(['idle:1500']);
    idleCb!();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('falls back to a timer without requestIdleCallback, and cancel stops it', () => {
    vi.useFakeTimers();
    try {
      const cb = vi.fn();
      const win = {
        requestAnimationFrame: (fn: FrameRequestCallback) =>
          setTimeout(() => fn(0), 16) as unknown as number,
        cancelAnimationFrame: (id: number) => clearTimeout(id),
        setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
        clearTimeout: (id: number) => clearTimeout(id),
      } as unknown as Window;
      afterFirstPaint(cb, win);
      vi.advanceTimersByTime(500);
      expect(cb).toHaveBeenCalledTimes(1);

      const cb2 = vi.fn();
      const cancel = afterFirstPaint(cb2, win);
      vi.advanceTimersByTime(20);
      cancel();
      vi.advanceTimersByTime(500);
      expect(cb2).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('scene helpers', () => {
  it('caps parallax at 6px from the pointer and 12px overall', () => {
    expect(parallaxOffset({ px: 1, py: 0, scrollY: 0 }).x).toBe(-POINTER_PARALLAX_PX);
    expect(parallaxOffset({ px: -50, py: 0, scrollY: 0 }).x).toBe(POINTER_PARALLAX_PX);
    const far = parallaxOffset({ px: 0, py: -1, scrollY: 1e6 });
    expect(Math.abs(far.y)).toBeLessThanOrEqual(PARALLAX_CAP_PX);
    expect(parallaxOffset({ px: NaN, py: Infinity, scrollY: NaN })).toEqual({ x: 0, y: 0 });
  });

  it('spaces bats 40 to 90 seconds apart and turns them off at zero chance', () => {
    for (const r of [0, 0.5, 1]) {
      for (const chance of [0.25, 1, 4]) {
        const d = nextBatDelayMs(chance, () => r)!;
        expect(d).toBeGreaterThanOrEqual(BAT_MIN_DELAY_MS);
        expect(d).toBeLessThanOrEqual(BAT_MAX_DELAY_MS);
      }
    }
    expect(nextBatDelayMs(0)).toBeNull();
  });

  it('treats opening, working, and waiting nodes as an active pipeline', () => {
    expect(isPipelineActive([])).toBe(false);
    expect(isPipelineActive([{ status: 'done' }, { status: 'queued' }, { status: 'failed' }])).toBe(
      false,
    );
    for (const status of ['opening', 'working', 'waitingForAgent', 'needsHuman'] as const) {
      expect(isPipelineActive([{ status: 'done' }, { status }])).toBe(true);
    }
  });
});
