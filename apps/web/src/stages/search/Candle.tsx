import type { CSSProperties } from 'react';
import { Flicker } from '../../motion/primitives/Flicker.js';

export interface CandleProps {
  /** `ember` shrinks the candle to a corner glow while a search is running. */
  variant?: 'lit' | 'ember';
  className?: string;
}

/**
 * A hand-drawn candle whose flame flickers (via `Flicker`, so it rests under
 * reduced motion). It is purely decorative — `aria-hidden` — and casts a warm
 * radial halo behind the hero input. When a search is running the page swaps it
 * to the `ember` variant, where it dims to a corner glow.
 */
export function Candle({ variant = 'lit', className }: CandleProps) {
  return (
    <div
      className={className ? `search-candle ${className}` : 'search-candle'}
      data-variant={variant}
      aria-hidden="true"
    >
      <span className="search-candle__halo" />
      <svg className="search-candle__art" viewBox="0 0 64 96" width="64" height="96" fill="none">
        {/* Candle body */}
        <rect x="24" y="44" width="16" height="44" rx="3" className="search-candle__wax" />
        <path d="M24 48c5 3 11 3 16 0" className="search-candle__wax-top" />
        {/* Wick */}
        <path d="M32 44v-6" className="search-candle__wick" />
        {/* Flame: flickers */}
        <Flicker as="div" className="search-candle__flame-wrap" cycleMs={3200}>
          <svg viewBox="0 0 64 96" className="search-candle__flame-svg" aria-hidden="true">
            <path
              className="search-candle__flame"
              d="M32 10c6 8 10 14 10 20a10 10 0 0 1-20 0c0-4 2-8 5-11 2 3 3 5 3 8 2-5 2-10-3-17 0 0 3 3 5 0Z"
            />
            <path
              className="search-candle__flame-core"
              d="M32 24c3 4 4 7 4 10a4 4 0 0 1-8 0c0-3 2-6 4-10Z"
            />
          </svg>
        </Flicker>
      </svg>
    </div>
  );
}

/** Rotating example prompts shown above the hero input. 3–6 required. */
export const EXAMPLE_PROMPTS: readonly string[] = [
  'acme',
  'a cozy cat café in Lviv',
  'dark-mode devtools',
  'midnight_oracle',
  'ghostly good coffee',
];

export interface RotatingPromptsProps {
  prompts?: readonly string[];
  /** Index of the currently shown prompt. */
  index: number;
}

/**
 * The animated eyebrow of rotating example prompts. The full list is rendered
 * so every prompt is in the DOM (and discoverable in tests); only the active
 * one is visible, cross-fading as `index` advances.
 */
export function RotatingPrompts({ prompts = EXAMPLE_PROMPTS, index }: RotatingPromptsProps) {
  const active =
    prompts.length > 0 ? ((index % prompts.length) + prompts.length) % prompts.length : 0;
  return (
    <p className="search-prompts" aria-hidden="true">
      <span className="search-prompts__lead">Try</span>
      <span className="search-prompts__stack">
        {prompts.map((p, i) => (
          <span
            key={p}
            className="search-prompts__item"
            data-active={i === active || undefined}
            style={{ '--n': i } as CSSProperties}
          >
            “{p}”
          </span>
        ))}
      </span>
    </p>
  );
}
