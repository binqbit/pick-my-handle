import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DPR_CAP,
  createAtmosphereEngine,
  emberAlpha,
  mixMood,
  oklchToRgb,
  particleBudget,
  recordFrame,
  spawnDust,
  spawnEmber,
  spawnWisp,
  splitBudget,
  stepDust,
  stepEmber,
  stepWisp,
  type AtmosphereEngine,
} from './engine.js';
import type { Mood } from './stageMood.js';

const mood: Mood = {
  hue: 40,
  emberRate: 6,
  windSpeed: 0.6,
  fogOpacity: 0.45,
  flashChance: 1,
  saturation: 1,
  fogPulse: false,
};

/** Deterministic PRNG (mulberry32). */
function seeded(seed = 1) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('pure helpers', () => {
  it('caps particles at 30 on small screens and uses the tier table otherwise', () => {
    expect(particleBudget(0, 1280)).toBe(70);
    expect(particleBudget(1, 1280)).toBe(40);
    expect(particleBudget(0, 375)).toBe(30);
    expect(particleBudget(2, 375)).toBe(15);
    expect(particleBudget(3, 1280)).toBe(0);
  });

  it('splits a budget into embers, dust, and a few wisps without exceeding it', () => {
    for (const n of [0, 15, 30, 40, 70]) {
      const s = splitBudget(n);
      expect(s.embers + s.dust + s.wisps).toBe(n);
      expect(s.wisps).toBeLessThanOrEqual(3);
    }
    expect(splitBudget(70).embers).toBeGreaterThan(splitBudget(70).dust);
  });

  it('keeps only the last 60 frame samples', () => {
    const w: number[] = [];
    for (let i = 0; i < 75; i++) recordFrame(w, i);
    expect(w).toHaveLength(60);
    expect(w[0]).toBe(15);
  });

  it('embers rise, flicker within [0, 1], and burn out', () => {
    const rand = seeded(3);
    const env = { width: 800, height: 600, wind: 0 };
    const p = spawnEmber(800, 600, rand);
    const y0 = p.y;
    let alive = true;
    let steps = 0;
    while (alive && steps < 2000) {
      alive = stepEmber(p, 1 / 60, env);
      const a = emberAlpha(p);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
      steps++;
    }
    expect(p.y).toBeLessThan(y0);
    expect(alive).toBe(false);
  });

  it('dust wraps around the edges and never dies', () => {
    const p = spawnDust(100, 100, seeded(5));
    p.x = 108; // right edge plus the 8px wrap margin
    p.vx = 10;
    expect(stepDust(p, 0.1, { width: 100, height: 100, wind: 0 })).toBe(true);
    expect(p.x).toBeLessThan(0);
  });

  it('wisps wait, then trail across and end once off screen', () => {
    const env = { width: 200, height: 200, wind: 0 };
    const w = spawnWisp(200, 200, seeded(7), 0.5);
    stepWisp(w, 0.25, env);
    expect(w.trail).toHaveLength(0);
    let alive = true;
    for (let i = 0; i < 2000 && alive; i++) alive = stepWisp(w, 1 / 30, env);
    expect(w.trail.length).toBeGreaterThan(2);
    expect(w.trail.length).toBeLessThanOrEqual(60);
    expect(alive).toBe(false);
  });

  it('cross-fades moods, taking the short way round the hue circle', () => {
    const a = { ...mood, hue: 350, emberRate: 2 };
    const b = { ...mood, hue: 10, emberRate: 10, fogPulse: true };
    const mid = mixMood(a, b, 0.5);
    expect(mid.hue).toBeCloseTo(0, 5);
    expect(mid.emberRate).toBe(6);
    expect(mixMood(a, b, 1)).toEqual(b);
  });

  it('converts OKLCH to 8-bit sRGB', () => {
    expect(oklchToRgb(1, 0, 0)).toEqual([255, 255, 255]);
    expect(oklchToRgb(0, 0, 0)).toEqual([0, 0, 0]);
    const [r, g, b] = oklchToRgb(0.7, 0.3, 40); // out of gamut, chroma reduced
    for (const v of [r, g, b]) expect(v).toBeGreaterThanOrEqual(0);
    expect(r).toBeGreaterThan(b);
  });
});

// ---------------------------------------------------------------------------
// Engine under jsdom with a mocked 2D context and a manual rAF queue.
// ---------------------------------------------------------------------------

function mockContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop: vi.fn() };
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
  } as unknown as CanvasRenderingContext2D;
}

let queue: Map<number, FrameRequestCallback>;
let nextId: number;
let now: number;
let hidden: boolean;
let engine: AtmosphereEngine | null;

/** Runs the pending frame `ms` after the previous one. */
function tick(ms = 16) {
  now += ms;
  const pending = [...queue.entries()];
  queue.clear();
  for (const [, cb] of pending) cb(now);
}

function setHidden(value: boolean) {
  hidden = value;
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  queue = new Map();
  nextId = 1;
  now = 0;
  hidden = false;
  engine = null;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queue.delete(id);
  });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => mockContext() as unknown as ReturnType<HTMLCanvasElement['getContext']>,
  );
});

afterEach(() => {
  engine?.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (document as { hidden?: boolean }).hidden;
});

describe('createAtmosphereEngine', () => {
  it('reports failure and schedules nothing when getContext returns null', () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    const onFailure = vi.fn();
    engine = createAtmosphereEngine(document.createElement('canvas'), { mood, tier: 0, onFailure });
    expect(onFailure).toHaveBeenCalledWith('no-context');
    expect(engine.running).toBe(false);
    expect(queue.size).toBe(0);
  });

  it('reports failure and stops on contextlost', () => {
    const onFailure = vi.fn();
    const canvas = document.createElement('canvas');
    engine = createAtmosphereEngine(canvas, { mood, tier: 0, onFailure });
    tick();
    expect(engine.running).toBe(true);
    canvas.dispatchEvent(new Event('contextlost', { cancelable: true }));
    expect(onFailure).toHaveBeenCalledWith('context-lost');
    expect(engine.running).toBe(false);
  });

  it('caps the backing store at 1.5x DPR', () => {
    vi.stubGlobal('devicePixelRatio', 3);
    const canvas = document.createElement('canvas');
    engine = createAtmosphereEngine(canvas, { mood, tier: 0 });
    expect(canvas.width).toBe(Math.round(window.innerWidth * DPR_CAP));
  });

  it('degrades one tier after a slow 60-frame window and clears the window', () => {
    const onTierChange = vi.fn();
    engine = createAtmosphereEngine(document.createElement('canvas'), {
      mood,
      tier: 0,
      onTierChange,
    });
    tick(16); // first frame has no interval
    for (let i = 0; i < 59; i++) tick(25);
    expect(engine.tier).toBe(0);
    expect(engine.frameWindow).toHaveLength(59);
    tick(25);
    expect(onTierChange).toHaveBeenCalledWith(1);
    expect(engine.tier).toBe(1);
    expect(engine.frameWindow).toHaveLength(0);
    expect(engine.running).toBe(true);
  });

  it('keeps the tier when frames are within budget', () => {
    engine = createAtmosphereEngine(document.createElement('canvas'), { mood, tier: 0 });
    for (let i = 0; i < 120; i++) tick(16);
    expect(engine.tier).toBe(0);
    expect(engine.frameWindow).toHaveLength(60);
  });

  it('pauses while the document is hidden and excludes the gap from the window', () => {
    engine = createAtmosphereEngine(document.createElement('canvas'), { mood, tier: 0 });
    tick();
    tick();
    expect(engine.frameWindow).toHaveLength(1);
    setHidden(true);
    expect(engine.running).toBe(false);
    expect(queue.size).toBe(0);
    setHidden(false);
    expect(engine.running).toBe(true);
    tick(5000); // resume frame: no interval recorded
    tick(16);
    expect(engine.frameWindow).toEqual([16, 16]);
  });

  it('pauses when the canvas leaves the viewport and resumes when it returns', () => {
    let ioCallback: IntersectionObserverCallback = () => {};
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: IntersectionObserverCallback) {
          ioCallback = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    engine = createAtmosphereEngine(document.createElement('canvas'), { mood, tier: 0 });
    const report = (isIntersecting: boolean) =>
      ioCallback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
    report(false);
    expect(engine.running).toBe(false);
    report(true);
    expect(engine.running).toBe(true);
  });

  it('draws nothing and stops at tier 3, restarting when fx allows', () => {
    engine = createAtmosphereEngine(document.createElement('canvas'), { mood, tier: 0, fx: 'off' });
    expect(engine.tier).toBe(3);
    expect(engine.running).toBe(false);
    engine.setFxTier('medium');
    expect(engine.tier).toBe(1);
    expect(engine.running).toBe(true);
    engine.setFxTier('off');
    expect(engine.running).toBe(false);
  });

  it('draws glow sprites without shadowBlur and stops after destroy', () => {
    const ctx = mockContext();
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(
      () => ctx as unknown as ReturnType<HTMLCanvasElement['getContext']>,
    );
    engine = createAtmosphereEngine(document.createElement('canvas'), {
      mood,
      tier: 0,
      rand: seeded(9),
    });
    engine.setMood({ ...mood, hue: 200, saturation: 0.35 });
    for (let i = 0; i < 30; i++) tick(16);
    expect(ctx.drawImage).toHaveBeenCalled();
    expect((ctx as unknown as Record<string, unknown>).shadowBlur).toBeUndefined();
    engine.destroy();
    expect(engine.running).toBe(false);
    expect(queue.size).toBe(0);
  });
});
