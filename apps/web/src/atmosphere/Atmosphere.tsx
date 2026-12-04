/**
 * Atmosphere (design: "Atmosphere engine"). Replaces `components/Atmosphere`.
 *
 * Layers, back to front, all `pointer-events: none` and `aria-hidden`:
 *   L0 sky: void gradient, one stage-hue tint per stage (cross-faded with
 *      opacity), and a moon with its halo
 *   L1 fog: two oversized soft gradients drifting on 48 s / 58 s loops
 *   L2 canvas: embers, dust, wisps (engine.ts, loaded after first paint)
 *   L3 silhouettes: far hill and house, mid trees and fence, near tombstones,
 *      with pointer/scroll parallax written to CSS vars
 *   accents: a rare bat crossing
 * Grain and vignette come from `body::before` / `body::after` (surfaces.css),
 * which paint above this layer.
 *
 * With `fx: off` or reduced motion no canvas is created and no engine is
 * loaded; the CSS layers render a static scene. If the engine fails the canvas
 * is hidden and the CSS layers stay.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { AgentStatus } from '../agent/AgentProvider.js';
import { useMotion } from '../motion/MotionProvider.js';
import { STAGES, type StageDef } from '../stages/stages.js';
import type { AtmosphereEngine } from './engine.js';
import { effectiveTier, initialTier, type QualityTier } from './quality.js';
import { BAT_FLIGHT_MS, afterFirstPaint, nextBatDelayMs, parallaxOffset } from './scene.js';
import { Silhouette } from './Silhouettes.js';
import { moodFor } from './stageMood.js';
import './atmosphere.css';

export type EngineModule = Pick<typeof import('./engine.js'), 'createAtmosphereEngine'>;
export type EngineLoader = () => Promise<EngineModule>;

const defaultLoader: EngineLoader = () => import('./engine.js');

export interface AtmosphereProps {
  stage: StageDef;
  agentStatus: AgentStatus;
  /** Any pipeline node opening, working, or waiting (raises ember rate). */
  pipelineActive: boolean;
  /** Loads the canvas engine. Injectable for tests. */
  loadEngine?: EngineLoader;
  /** Schedules work after first paint; returns a cancel function. Injectable for tests. */
  schedule?: (cb: () => void) => () => void;
}

/** Starting adaptive tier from device hints. */
function deviceTier(): QualityTier {
  if (typeof navigator === 'undefined') return 0;
  const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
  let reducedData = false;
  try {
    reducedData = window.matchMedia?.('(prefers-reduced-data: reduce)').matches ?? false;
  } catch {
    reducedData = false;
  }
  return initialTier({
    hardwareConcurrency: nav.hardwareConcurrency,
    reducedData,
    saveData: nav.connection?.saveData,
  });
}

/** Pointer parallax needs a precise hovering pointer; touch devices get none. */
function finePointer(): boolean {
  try {
    return window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? false;
  } catch {
    return false;
  }
}

/**
 * One rAF-throttled pointer + scroll listener writing `--atmo-px` / `--atmo-py`
 * on `el`. No React state, so nothing re-renders while the pointer moves.
 */
function useParallax(el: React.RefObject<HTMLElement>, enabled: boolean) {
  useEffect(() => {
    const node = el.current;
    if (!enabled || !node || !finePointer()) return;
    let px = 0;
    let py = 0;
    let raf = 0;
    const write = () => {
      raf = 0;
      const o = parallaxOffset({ px, py, scrollY: window.scrollY });
      node.style.setProperty('--atmo-px', `${o.x.toFixed(2)}px`);
      node.style.setProperty('--atmo-py', `${o.y.toFixed(2)}px`);
    };
    const request = () => {
      if (!raf) raf = requestAnimationFrame(write);
    };
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      px = (e.clientX / w) * 2 - 1;
      py = (e.clientY / h) * 2 - 1;
      request();
    };
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('scroll', request, { passive: true });
    request();
    return () => {
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('scroll', request);
      if (raf) cancelAnimationFrame(raf);
      node.style.removeProperty('--atmo-px');
      node.style.removeProperty('--atmo-py');
    };
  }, [el, enabled]);
}

interface Bat {
  id: number;
  /** 1 flies left to right, -1 right to left. */
  dir: 1 | -1;
  /** Vertical position as a percentage of the viewport. */
  top: number;
  scale: number;
}

/**
 * Schedules a bat every 40 to 90 s while `enabled`. The crossing is a dark
 * silhouette moving across the sky: no luminance flashes. Skips while the tab
 * is hidden.
 */
function useBats(enabled: boolean, flashChance: number): Bat | null {
  const [bat, setBat] = useState<Bat | null>(null);
  const chance = useRef(flashChance);
  chance.current = flashChance;

  useEffect(() => {
    if (!enabled) {
      setBat(null);
      return;
    }
    let next: ReturnType<typeof setTimeout> | undefined;
    let clear: ReturnType<typeof setTimeout> | undefined;
    let id = 0;
    const plan = () => {
      const delay = nextBatDelayMs(chance.current);
      next = setTimeout(fly, delay ?? 60_000);
    };
    const fly = () => {
      if (nextBatDelayMs(chance.current) !== null && !document.hidden) {
        id += 1;
        setBat({
          id,
          dir: Math.random() < 0.5 ? 1 : -1,
          top: 8 + Math.random() * 22,
          scale: 0.7 + Math.random() * 0.5,
        });
        clear = setTimeout(() => setBat(null), BAT_FLIGHT_MS);
      }
      plan();
    };
    plan();
    return () => {
      clearTimeout(next);
      clearTimeout(clear);
    };
  }, [enabled]);

  return bat;
}

function BatSprite({ bat }: { bat: Bat }) {
  return (
    <div
      className="atmo__bat"
      data-dir={bat.dir === 1 ? 'ltr' : 'rtl'}
      style={{ '--bat-top': `${bat.top}%`, '--bat-scale': bat.scale } as CSSProperties}
      aria-hidden="true"
    >
      <div className="atmo__bat-bob">
        <svg
          className="atmo__bat-body"
          viewBox="0 0 64 28"
          width="44"
          height="20"
          focusable="false"
        >
          <path d="M32 9c-1.6 0-2.6-2.4-2.8-4.2-.8 1.4-1.6 2.4-2.2 3C21 5 13 4 2 9c6 1 9.6 3.8 11 7.6 2.4-1.8 5.4-2 7.8-.6 1.6-2 4.6-2.6 6.2-1.2.8 2.6 2.6 4.6 5 6.2 2.4-1.6 4.2-3.6 5-6.2 1.6-1.4 4.6-.8 6.2 1.2 2.4-1.4 5.4-1.2 7.8.6C52.4 12.8 56 10 62 9 51 4 43 5 37 7.8c-.6-.6-1.4-1.6-2.2-3C34.6 6.6 33.6 9 32 9Z" />
        </svg>
      </div>
    </div>
  );
}

export function Atmosphere({
  stage,
  agentStatus,
  pipelineActive,
  loadEngine = defaultLoader,
  schedule = afterFirstPaint,
}: AtmosphereProps) {
  const { reduced, effectiveFx } = useMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<AtmosphereEngine | null>(null);

  const mood = useMemo(
    () => moodFor(stage, agentStatus, pipelineActive),
    [stage, agentStatus, pipelineActive],
  );
  const moodRef = useRef(mood);
  moodRef.current = mood;
  const fxRef = useRef(effectiveFx);
  fxRef.current = effectiveFx;

  const [startTier] = useState(deviceTier);
  const [engineTier, setEngineTier] = useState<QualityTier | null>(null);
  const [mod, setMod] = useState<EngineModule | null>(null);
  const [failed, setFailed] = useState(false);

  const canvasAllowed = !reduced && effectiveFx !== 'off';

  // Load the engine module once, after first paint, and only if a canvas will be used.
  const loaderRef = useRef(loadEngine);
  loaderRef.current = loadEngine;
  const wantEngine = canvasAllowed && !failed && mod === null;
  useEffect(() => {
    if (!wantEngine) return;
    let alive = true;
    const cancel = schedule(() => {
      loaderRef.current().then(
        (m) => {
          if (alive) setMod(() => m);
        },
        () => {
          if (alive) setFailed(true);
        },
      );
    });
    return () => {
      alive = false;
      cancel();
    };
  }, [wantEngine, schedule]);

  // Create the engine on the canvas; destroy it when the canvas goes away.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!mod || !canvasAllowed || failed || !canvas) return;
    let engine: AtmosphereEngine;
    try {
      engine = mod.createAtmosphereEngine(canvas, {
        mood: moodRef.current,
        tier: startTier,
        fx: fxRef.current,
        onFailure: () => setFailed(true),
        onTierChange: (t) => setEngineTier(t),
      });
    } catch {
      setFailed(true);
      return;
    }
    engineRef.current = engine;
    setEngineTier(engine.tier);
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [mod, canvasAllowed, failed, startTier]);

  useEffect(() => {
    engineRef.current?.setMood(mood);
  }, [mood]);

  useEffect(() => {
    engineRef.current?.setFxTier(effectiveFx);
  }, [effectiveFx]);

  useParallax(rootRef, !reduced);

  // Bats only at the two richest tiers and never under reduced motion.
  const tier = engineTier ?? effectiveTier(startTier, effectiveFx);
  const bat = useBats(!reduced && effectiveFx !== 'off' && tier <= 1, mood.flashChance);

  const style = {
    '--atmo-fog': mood.fogOpacity.toFixed(3),
    '--atmo-mute': (1 - mood.saturation).toFixed(3),
  } as CSSProperties;

  return (
    <div
      ref={rootRef}
      className="atmo"
      aria-hidden="true"
      data-testid="atmosphere"
      data-canvas={!canvasAllowed ? 'off' : failed ? 'failed' : 'on'}
      data-pulse={mood.fogPulse || undefined}
      data-agent={agentStatus}
      style={style}
    >
      <div className="atmo__sky" aria-hidden="true" />
      {STAGES.map((s) => (
        <div
          key={s.id}
          className="atmo__tint"
          data-active={s.id === stage.id || undefined}
          style={{ '--tint-hue': s.hue } as CSSProperties}
          aria-hidden="true"
        />
      ))}
      <div className="atmo__moon" aria-hidden="true" />
      <Silhouette depth="far" />
      <div className="atmo__mist" aria-hidden="true">
        <div className="atmo__fog atmo__fog--a" />
        <div className="atmo__fog atmo__fog--b" />
      </div>
      {bat && <BatSprite key={bat.id} bat={bat} />}
      {canvasAllowed && (
        <canvas ref={canvasRef} className="atmo__canvas" hidden={failed} aria-hidden="true" />
      )}
      <Silhouette depth="mid" />
      <Silhouette depth="near" />
      <div className="atmo__mute" aria-hidden="true" />
    </div>
  );
}
