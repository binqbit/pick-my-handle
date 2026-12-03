import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_STAGE, STAGES, matchesStage, stageFromPath } from './stages.js';

// Vitest runs from apps/web; CSS imports are stubbed, so read the file directly.
const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');

/** Returns the `--stage-hue` value declared in the `[data-stage='{id}']` rule, or null. */
function stageHueFromCss(id: string): number | null {
  const rule = tokens.match(new RegExp(`\\[data-stage='${id}'\\]\\s*{([^}]*)}`))?.[1];
  const hue = rule?.match(/--stage-hue:\s*([^;]+);/)?.[1]?.trim();
  return hue === undefined ? null : Number(hue);
}

/** Strict syntax check for `oklch(L C H)` with L in [0, 1], C >= 0, H in [0, 360). */
function isValidOklch(value: string): boolean {
  const m = value.match(/^oklch\((\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)\)$/);
  if (!m) return false;
  const [l, c, h] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return l >= 0 && l <= 1 && c >= 0 && h >= 0 && h < 360;
}

const stageArb = fc.constantFrom(...STAGES);

// Paths that no stage route claims: random segments, plus near-misses such as
// "/planner" or "/launchx" that share a prefix with a stage route.
const segment = fc.stringMatching(/^[a-z0-9._~-]{0,12}$/);
const unknownPathArb = fc
  .oneof(
    fc.array(segment, { minLength: 1, maxLength: 4 }).map((parts) => `/${parts.join('/')}`),
    fc.tuple(stageArb, fc.stringMatching(/^[a-z0-9]{1,6}$/)).map(([s, tail]) => `${s.to}${tail}`),
    fc.string(),
  )
  .filter((path) => !STAGES.some((s) => matchesStage(s, path)));

describe('Property 16: Stage theming resolves correctly', () => {
  /** **Validates: Requirements 1.3, 1.4, 1.6, 12.4** */
  it('every stage has a valid hue, a valid glow, and a matching [data-stage] rule', () => {
    fc.assert(
      fc.property(stageArb, (stage) => {
        expect(Number.isInteger(stage.hue)).toBe(true);
        expect(stage.hue).toBeGreaterThanOrEqual(0);
        expect(stage.hue).toBeLessThan(360);
        expect(isValidOklch(`oklch(0.72 0.17 ${stage.hue})`)).toBe(true);
        expect(stageHueFromCss(stage.id)).toBe(stage.hue);
      }),
    );
  });

  /** **Validates: Requirements 1.3, 1.4, 1.6, 12.4** */
  it('stageFromPath falls back to search for unknown paths', () => {
    fc.assert(
      fc.property(unknownPathArb, (path) => {
        expect(stageFromPath(path).id).toBe('search');
      }),
      { numRuns: 300 },
    );
  });
});

describe('stageFromPath', () => {
  it('resolves each stage route and its sub-paths', () => {
    for (const stage of STAGES) expect(stageFromPath(stage.to).id).toBe(stage.id);
    expect(stageFromPath('/plan/step').id).toBe('plan');
    expect(stageFromPath('/planner').id).toBe(DEFAULT_STAGE.id);
  });

  it('defaults the :root stage hue to the search hue', () => {
    expect(tokens).toMatch(new RegExp(`--stage-hue:\\s*${DEFAULT_STAGE.hue};`));
  });
});
