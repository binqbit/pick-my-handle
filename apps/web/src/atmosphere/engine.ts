/**
 * Atmosphere canvas engine (design: "Atmosphere engine", layer L2).
 *
 * One canvas, one requestAnimationFrame loop for embers, dust motes, and wisps.
 * Glows are pre-rendered sprites drawn with `drawImage` (never `shadowBlur`),
 * the backing store is capped at 1.5x DPR, and the loop pauses while the tab is
 * hidden or the canvas is offscreen. Frame intervals feed `adaptQuality`; tier 3
 * clears the canvas and stops the loop.
 *
 * The particle helpers below are deterministic and DOM-free (randomness is
 * injected) so they can be unit tested. They mutate particles in place to
 * avoid per-frame allocation.
 */
import type { FxQuality } from '../motion/prefs.js';
import {
  TIER_PARTICLES,
  WINDOW_FRAMES,
  adaptQuality,
  clampTier,
  effectiveTier,
  type QualityTier,
} from './quality.js';
import { clampHue, type Mood } from './stageMood.js';

export type Rand = () => number;

export const DPR_CAP = 1.5;
export const SMALL_SCREEN_PX = 640;
export const SMALL_SCREEN_PARTICLES = 30;
export const MOOD_FADE_MS = 1100;
/** Simulation step cap so a long frame never teleports particles. */
const MAX_STEP_S = 0.05;
/** Engine wind units to px/s for embers, dust, and wisps. */
const EMBER_WIND_PX = 16;
const DUST_WIND_PX = 9;
const WISP_WIND_PX = 10;
const SPRITE_PX = 64;

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

export type Rgb = readonly [number, number, number];

function oklchToLinear(l: number, c: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

const inGamut = (rgb: number[]) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

function encode(v: number): number {
  const x = Math.min(1, Math.max(0, v));
  const g = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.round(g * 255);
}

/**
 * OKLCH to 8-bit sRGB. Out-of-gamut colours keep lightness and hue and lose
 * chroma (binary search), which matches how browsers map OKLCH tokens.
 */
export function oklchToRgb(l: number, c: number, hue: number): Rgb {
  const h = clampHue(hue);
  let lin = oklchToLinear(l, c, h);
  if (!inGamut(lin)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(l, mid, h))) lo = mid;
      else hi = mid;
    }
    lin = oklchToLinear(l, lo, h);
  }
  return [encode(lin[0]), encode(lin[1]), encode(lin[2])];
}

const rgba = ([r, g, b]: Rgb, a: number) => `rgba(${r},${g},${b},${a})`;

// ---------------------------------------------------------------------------
// Mood cross-fade
// ---------------------------------------------------------------------------

/** Ease-in-out cubic on [0, 1]. */
export function ease(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Interpolates two moods at `t` in [0, 1]. Hue takes the shorter way round. */
export function mixMood(from: Mood, to: Mood, t: number): Mood {
  const k = Math.min(1, Math.max(0, t));
  const dh = ((to.hue - from.hue + 540) % 360) - 180;
  return {
    hue: clampHue(from.hue + dh * k),
    emberRate: lerp(from.emberRate, to.emberRate, k),
    windSpeed: lerp(from.windSpeed, to.windSpeed, k),
    fogOpacity: lerp(from.fogOpacity, to.fogOpacity, k),
    flashChance: lerp(from.flashChance, to.flashChance, k),
    saturation: lerp(from.saturation, to.saturation, k),
    fogPulse: k >= 1 ? to.fogPulse : from.fogPulse || to.fogPulse,
  };
}

// ---------------------------------------------------------------------------
// Budgets and frame window
// ---------------------------------------------------------------------------

/** Total particle cap for a tier and viewport width (30 on small screens). */
export function particleBudget(tier: number, cssWidth: number): number {
  const base = TIER_PARTICLES[clampTier(tier)] ?? 0;
  return cssWidth < SMALL_SCREEN_PX ? Math.min(base, SMALL_SCREEN_PARTICLES) : base;
}

export interface BudgetSplit {
  embers: number;
  dust: number;
  wisps: number;
}

/** Splits a particle budget into embers, dust motes, and a few wisps. */
export function splitBudget(total: number): BudgetSplit {
  const n = Math.max(0, Math.floor(total));
  if (n === 0) return { embers: 0, dust: 0, wisps: 0 };
  const wisps = n >= 60 ? 3 : n >= 25 ? 2 : 1;
  const dust = Math.round((n - wisps) * 0.3);
  return { embers: n - wisps - dust, dust, wisps };
}

/** Appends a frame time, keeping only the most recent `WINDOW_FRAMES`. */
export function recordFrame(buf: number[], ms: number): number[] {
  buf.push(ms);
  if (buf.length > WINDOW_FRAMES) buf.splice(0, buf.length - WINDOW_FRAMES);
  return buf;
}

// ---------------------------------------------------------------------------
// Particles
// ---------------------------------------------------------------------------

export interface Env {
  width: number;
  height: number;
  /** Mood wind speed (engine units). */
  wind: number;
}

const between = (rand: Rand, lo: number, hi: number) => lo + (hi - lo) * rand();

export interface Ember {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  phase: number;
  sway: number;
  swayFreq: number;
  flicker: number;
}

/**
 * New ember rising from the bottom band. With `prewarm` it starts somewhere
 * up the screen, partway through its life, so the first frame is not empty.
 */
export function spawnEmber(width: number, height: number, rand: Rand, prewarm = false): Ember {
  const life = between(rand, 5, 10);
  const vy = -between(rand, 16, 42);
  const age = prewarm ? rand() * life * 0.6 : 0;
  return {
    x: rand() * width,
    y: prewarm ? height + vy * age : height + between(rand, 4, 24),
    vx: between(rand, -4, 4),
    vy,
    age,
    life,
    size: between(rand, 0.8, 2.1),
    phase: rand() * Math.PI * 2,
    sway: between(rand, 5, 16),
    swayFreq: between(rand, 0.6, 1.6),
    flicker: between(rand, 6, 13),
  };
}

/** Advances an ember by `dt` seconds. Returns false once it has burnt out or left the top. */
export function stepEmber(p: Ember, dt: number, env: Env): boolean {
  p.age += dt;
  p.y += p.vy * dt;
  p.x += (p.vx + env.wind * EMBER_WIND_PX + Math.sin(p.age * p.swayFreq + p.phase) * p.sway) * dt;
  return p.age < p.life && p.y > -24 && p.x > -40 && p.x < env.width + 40;
}

/** Ember opacity in [0, 1]: fade in, irregular flicker, fade out. */
export function emberAlpha(p: Ember): number {
  const fadeIn = Math.min(1, p.age / 0.6);
  const fadeOut = Math.min(1, Math.max(0, (p.life - p.age) / 1.6));
  const flick =
    0.72 +
    0.18 * Math.sin(p.age * p.flicker + p.phase) +
    0.1 * Math.sin(p.age * p.flicker * 2.7 + p.phase * 1.3);
  return Math.min(1, Math.max(0, fadeIn * fadeOut * flick));
}

/** Ember radius in px; embers shrink as they cool. */
export function emberSize(p: Ember): number {
  return p.size * (1 - 0.45 * Math.min(1, p.age / p.life));
}

export interface Dust {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  size: number;
  phase: number;
  alpha: number;
}

export function spawnDust(width: number, height: number, rand: Rand): Dust {
  return {
    x: rand() * width,
    y: rand() * height,
    vx: between(rand, -3, 3),
    vy: between(rand, -3.5, 2),
    age: 0,
    size: between(rand, 0.6, 1.5),
    phase: rand() * Math.PI * 2,
    alpha: between(rand, 0.1, 0.3),
  };
}

/** Slow drift that wraps around the edges. Dust never dies. */
export function stepDust(p: Dust, dt: number, env: Env): boolean {
  p.age += dt;
  p.x += (p.vx + env.wind * DUST_WIND_PX) * dt;
  p.y += (p.vy + Math.sin(p.age * 0.35 + p.phase) * 2.5) * dt;
  const m = 8;
  if (p.x < -m) p.x += env.width + 2 * m;
  else if (p.x > env.width + m) p.x -= env.width + 2 * m;
  if (p.y < -m) p.y += env.height + 2 * m;
  else if (p.y > env.height + m) p.y -= env.height + 2 * m;
  return true;
}

export function dustAlpha(p: Dust): number {
  return p.alpha * (0.6 + 0.4 * Math.sin(p.age * 0.8 + p.phase));
}

export const WISP_TRAIL_POINTS = 30;
const WISP_SAMPLE_S = 0.1;

export interface Wisp {
  x: number;
  y: number;
  y0: number;
  dir: 1 | -1;
  speed: number;
  amp: number;
  freq: number;
  phase: number;
  age: number;
  /** Seconds to wait before appearing. */
  delay: number;
  /** Flat [x0, y0, x1, y1, ...] trail, oldest first. */
  trail: number[];
  sampleAcc: number;
}

/** A faint ribbon that enters from one side after `delay` seconds. */
export function spawnWisp(
  width: number,
  height: number,
  rand: Rand,
  delay = between(rand, 3, 10),
): Wisp {
  const dir: 1 | -1 = rand() < 0.5 ? 1 : -1;
  const y0 = between(rand, 0.4, 0.85) * height;
  return {
    x: dir === 1 ? -20 : width + 20,
    y: y0,
    y0,
    dir,
    speed: between(rand, 28, 48),
    amp: between(rand, 10, 28),
    freq: between(rand, 0.5, 1.1),
    phase: rand() * Math.PI * 2,
    age: 0,
    delay,
    trail: [],
    sampleAcc: 0,
  };
}

/** Moves the wisp head along a sinusoid and samples its trail. Returns false once the whole ribbon has left. */
export function stepWisp(p: Wisp, dt: number, env: Env): boolean {
  if (p.delay > 0) {
    p.delay -= dt;
    return true;
  }
  p.age += dt;
  p.x += (p.dir * p.speed + env.wind * WISP_WIND_PX) * dt;
  p.y =
    p.y0 +
    Math.sin(p.age * p.freq + p.phase) * p.amp +
    Math.sin(p.age * p.freq * 2.3) * p.amp * 0.35;
  p.sampleAcc += dt;
  if (p.sampleAcc >= WISP_SAMPLE_S || p.trail.length === 0) {
    p.sampleAcc = 0;
    p.trail.push(p.x, p.y);
    if (p.trail.length > WISP_TRAIL_POINTS * 2) p.trail.splice(0, 2);
  }
  const tailX = p.trail[0] ?? p.x;
  const margin = 40;
  const headOut = p.x < -margin || p.x > env.width + margin;
  const tailOut = tailX < -margin || tailX > env.width + margin;
  return !(headOut && tailOut && p.age > 1);
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export interface AtmosphereEngineOptions {
  mood: Mood;
  /** Starting adaptive tier (see `initialTier`). */
  tier: number;
  /** User FX choice; the effective tier is the more conservative of the two. */
  fx?: FxQuality;
  /** Called once if the 2D context is unavailable, lost, or drawing throws. */
  onFailure?: (reason: 'no-context' | 'context-lost' | 'error') => void;
  /** Called with the new effective tier whenever it changes. */
  onTierChange?: (tier: QualityTier) => void;
  /** Injectable randomness (tests). */
  rand?: Rand;
}

export interface AtmosphereEngine {
  setMood(mood: Mood): void;
  setFxTier(fx: FxQuality): void;
  destroy(): void;
  /** Current effective tier. */
  readonly tier: QualityTier;
  /** Adaptive tier; never decreases within a session. */
  readonly adaptiveTier: QualityTier;
  /** Frame-time samples in the current rolling window (diagnostics, tests). */
  readonly frameWindow: readonly number[];
  /** True while a frame is scheduled. */
  readonly running: boolean;
}

interface Sprites {
  key: string;
  ember: HTMLCanvasElement;
  dust: HTMLCanvasElement;
  wisp: string;
}

function paintSprite(
  canvas: HTMLCanvasElement,
  stops: ReadonlyArray<readonly [number, string]>,
): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const r = SPRITE_PX / 2;
  ctx.clearRect(0, 0, SPRITE_PX, SPRITE_PX);
  const g = ctx.createRadialGradient(r, r, 0, r, r, r);
  for (const [at, colour] of stops) g.addColorStop(at, colour);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
  return true;
}

export function createAtmosphereEngine(
  canvas: HTMLCanvasElement,
  options: AtmosphereEngineOptions,
): AtmosphereEngine {
  const rand = options.rand ?? Math.random;
  let fx: FxQuality = options.fx ?? 'high';
  let adaptive = clampTier(options.tier);
  let tier = effectiveTier(adaptive, fx);

  let fromMood: Mood = { ...options.mood };
  let toMood: Mood = { ...options.mood };
  let mood: Mood = { ...options.mood };
  /** Fade start in rAF time; null means "start on the next frame". */
  let fadeStart: number | null = null;
  let fading = false;

  let raf = 0;
  let last: number | null = null;
  let destroyed = false;
  let failed = false;
  let docHidden = typeof document !== 'undefined' && document.hidden;
  let onscreen = true;
  const frames: number[] = [];

  let cssW = 0;
  let cssH = 0;
  const embers: Ember[] = [];
  const dust: Dust[] = [];
  const wisps: Wisp[] = [];
  let split: BudgetSplit = { embers: 0, dust: 0, wisps: 0 };
  let emberAcc = 0;
  let sprites: Sprites | null = null;

  const cleanups: Array<() => void> = [];

  const fail = (reason: 'no-context' | 'context-lost' | 'error') => {
    if (failed || destroyed) return;
    failed = true;
    stop();
    options.onFailure?.(reason);
  };

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d', { alpha: true });
  } catch {
    ctx = null;
  }

  const shouldRun = () =>
    !destroyed && !failed && !docHidden && onscreen && tier < 3 && ctx !== null;

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    last = null;
  }

  function schedule() {
    if (raf || !shouldRun()) return;
    raf = requestAnimationFrame(frame);
  }

  function clear() {
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  function resize() {
    const w = canvas.clientWidth || window.innerWidth || 0;
    const h = canvas.clientHeight || window.innerHeight || 0;
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    cssW = w;
    cssH = h;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    applyBudget();
  }

  function applyBudget() {
    const next = splitBudget(particleBudget(tier, cssW));
    const grow = next.embers > split.embers;
    split = next;
    if (embers.length > split.embers) embers.length = split.embers;
    if (dust.length > split.dust) dust.length = split.dust;
    while (dust.length < split.dust) dust.push(spawnDust(cssW, cssH, rand));
    if (wisps.length > split.wisps) wisps.length = split.wisps;
    while (wisps.length < split.wisps)
      wisps.push(spawnWisp(cssW, cssH, rand, between(rand, 0.5, 5)));
    if (grow && embers.length === 0) {
      const warm = Math.min(split.embers, Math.round(mood.emberRate * 3));
      for (let i = 0; i < warm; i++) embers.push(spawnEmber(cssW, cssH, rand, true));
    }
  }

  function ensureSprites(): Sprites | null {
    const sat = Math.min(1, Math.max(0, mood.saturation));
    const key = `${Math.round(mood.hue)}|${Math.round(sat * 40)}`;
    if (sprites?.key === key) return sprites;
    const ember = sprites?.ember ?? document.createElement('canvas');
    const dot = sprites?.dust ?? document.createElement('canvas');
    ember.width = ember.height = SPRITE_PX;
    dot.width = dot.height = SPRITE_PX;
    const core = oklchToRgb(0.97, 0.07 * sat, 85);
    const hot = oklchToRgb(0.84, 0.15 * sat, mood.hue);
    const glow = oklchToRgb(0.7, 0.18 * sat, mood.hue);
    const pale = oklchToRgb(0.9, 0.035 * sat, mood.hue);
    const ok =
      paintSprite(ember, [
        [0, rgba(core, 1)],
        [0.1, rgba(core, 0.95)],
        [0.2, rgba(hot, 0.7)],
        [0.42, rgba(glow, 0.22)],
        [1, rgba(glow, 0)],
      ]) &&
      paintSprite(dot, [
        [0, rgba(pale, 0.9)],
        [0.35, rgba(pale, 0.35)],
        [1, rgba(pale, 0)],
      ]);
    if (!ok) return null;
    sprites = { key, ember, dust: dot, wisp: rgba(oklchToRgb(0.86, 0.06 * sat, mood.hue), 1) };
    return sprites;
  }

  function updateMood(now: number) {
    if (!fading) return;
    if (fadeStart === null) fadeStart = now;
    const t = (now - fadeStart) / MOOD_FADE_MS;
    mood = mixMood(fromMood, toMood, ease(t));
    if (t >= 1) {
      mood = { ...toMood };
      fading = false;
    }
  }

  function simulate(dt: number) {
    const env: Env = { width: cssW, height: cssH, wind: mood.windSpeed };

    emberAcc = Math.min(emberAcc + mood.emberRate * dt, 3);
    while (emberAcc >= 1) {
      emberAcc -= 1;
      if (embers.length < split.embers) embers.push(spawnEmber(cssW, cssH, rand));
    }
    for (let i = embers.length - 1; i >= 0; i--) {
      const p = embers[i]!;
      if (!stepEmber(p, dt, env)) {
        embers[i] = embers[embers.length - 1]!;
        embers.pop();
      }
    }
    for (const p of dust) stepDust(p, dt, env);
    for (let i = 0; i < wisps.length; i++) {
      if (!stepWisp(wisps[i]!, dt, env)) wisps[i] = spawnWisp(cssW, cssH, rand);
    }
  }

  function draw(c: CanvasRenderingContext2D, s: Sprites) {
    c.clearRect(0, 0, cssW, cssH);

    // Wisps: faint tapering ribbons, strongest at the head.
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = s.wisp;
    c.lineCap = 'round';
    const wispBase = 0.05 + 0.12 * Math.min(1, Math.max(0, mood.fogOpacity));
    for (const w of wisps) {
      const n = w.trail.length / 2;
      if (n < 2) continue;
      const appear = Math.min(1, w.age / 1.5);
      for (let i = 1; i < n; i++) {
        const k = i / (n - 1);
        c.globalAlpha = wispBase * appear * k * k;
        c.lineWidth = 0.6 + 2.6 * k;
        c.beginPath();
        c.moveTo(w.trail[2 * i - 2]!, w.trail[2 * i - 1]!);
        c.lineTo(w.trail[2 * i]!, w.trail[2 * i + 1]!);
        c.stroke();
      }
    }

    // Dust and embers glow additively.
    c.globalCompositeOperation = 'lighter';
    for (const p of dust) {
      const d = p.size * 6;
      c.globalAlpha = dustAlpha(p);
      c.drawImage(s.dust, p.x - d / 2, p.y - d / 2, d, d);
    }
    for (const p of embers) {
      const a = emberAlpha(p);
      if (a <= 0.01) continue;
      const d = emberSize(p) * 11 * (0.9 + 0.1 * a);
      c.globalAlpha = a;
      c.drawImage(s.ember, p.x - d / 2, p.y - d / 2, d, d);
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
  }

  function setTier(next: QualityTier) {
    if (next === tier) return;
    tier = next;
    frames.length = 0;
    applyBudget();
    options.onTierChange?.(tier);
    if (tier >= 3) {
      stop();
      clear();
    } else {
      schedule();
    }
  }

  function frame(now: number) {
    raf = 0;
    if (!shouldRun() || !ctx) return;
    // Hidden-tab frames (and the gap before a resume) never enter the window.
    if (typeof document !== 'undefined' && document.hidden) {
      docHidden = true;
      last = null;
      return;
    }
    const interval = last === null ? null : now - last;
    last = now;

    try {
      updateMood(now);
      const s = ensureSprites();
      if (!s) {
        fail('no-context');
        return;
      }
      simulate(interval === null ? 1 / 60 : Math.min(interval / 1000, MAX_STEP_S));
      draw(ctx, s);
    } catch {
      fail('error');
      return;
    }

    if (interval !== null) {
      recordFrame(frames, interval);
      const nextAdaptive = adaptQuality(frames, tier);
      if (nextAdaptive !== tier) {
        adaptive = Math.max(adaptive, nextAdaptive) as QualityTier;
        setTier(effectiveTier(adaptive, fx));
        if (tier >= 3) return;
      }
    }
    schedule();
  }

  // --- wiring -------------------------------------------------------------

  if (!ctx) {
    fail('no-context');
  } else {
    const onVisibility = () => {
      docHidden = document.hidden;
      if (docHidden) stop();
      else schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility));

    const onLost = (e: Event) => {
      e.preventDefault();
      fail('context-lost');
    };
    canvas.addEventListener('contextlost', onLost);
    cleanups.push(() => canvas.removeEventListener('contextlost', onLost));

    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        onscreen = entry.isIntersecting;
        if (onscreen) schedule();
        else stop();
      });
      io.observe(canvas);
      cleanups.push(() => io.disconnect());
    }

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => resize());
      ro.observe(canvas);
      cleanups.push(() => ro.disconnect());
    } else {
      window.addEventListener('resize', resize);
      cleanups.push(() => window.removeEventListener('resize', resize));
    }

    resize();
    schedule();
  }

  return {
    setMood(next: Mood) {
      fromMood = { ...mood };
      toMood = { ...next };
      fadeStart = null;
      fading = true;
    },
    setFxTier(nextFx: FxQuality) {
      fx = nextFx;
      if (failed || destroyed) return;
      setTier(effectiveTier(adaptive, fx));
    },
    destroy() {
      if (destroyed) return;
      stop();
      clear();
      destroyed = true;
      for (const fn of cleanups.splice(0)) fn();
      embers.length = 0;
      dust.length = 0;
      wisps.length = 0;
    },
    get tier() {
      return tier;
    },
    get adaptiveTier() {
      return adaptive;
    },
    get frameWindow() {
      return frames;
    },
    get running() {
      return raf !== 0;
    },
  };
}
