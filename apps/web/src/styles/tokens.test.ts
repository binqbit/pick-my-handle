import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

// Vitest runs from apps/web; CSS imports are stubbed, so read the file directly.
const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');

/** Custom properties declared in the first `:root` rule (the hex fallback palette and scales). */
function rootDeclarations(source: string): Map<string, string> {
  const start = source.indexOf(':root {');
  if (start < 0) throw new Error('tokens.css has no :root rule');
  let depth = 0;
  let end = start;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) {
      end = i;
      break;
    }
  }
  const body = source.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '');
  const decls = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) decls.set(m[1]!, m[2]!.trim());
  return decls;
}

const tokens = rootDeclarations(css);

function hex(name: string): string {
  const value = tokens.get(name);
  if (!value || !/^#[0-9a-f]{6}$/i.test(value))
    throw new Error(`${name} is not a 6-digit hex token: ${value}`);
  return value;
}

type Rgb = readonly [number, number, number];

const toRgb = (h: string): Rgb => {
  const n = Number.parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** WCAG 2.1 relative luminance. */
function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.1 contrast ratio, in [1, 21]. */
function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const ratio = (fg: string, bg: string) => contrast(toRgb(hex(fg)), toRgb(hex(bg)));

// Surfaces text and UI can sit on (page floor up to raised card).
const SURFACES = [
  '--void-950',
  '--void-900',
  '--void-850',
  '--void-800',
  '--void-700',
  '--void-600',
];

// Tokens the design uses as body-size text colours on dark surfaces.
const TEXT = [
  '--ink-100',
  '--ink-300',
  '--ink-500',
  '--bone-100',
  '--bone-300',
  '--pumpkin-500',
  '--pumpkin-400',
  '--pumpkin-300',
  '--candy-400',
  '--candy-300',
  '--ecto-400',
  '--state-available',
  '--state-taken',
  '--state-invalid',
  '--state-unverified',
];

// Large text (headings, display) may also use the saturated candy accent.
const LARGE_TEXT = [...TEXT, '--candy-500'];

// Accents that draw interactive boundaries: active/selected borders, state chips, focus.
const UI_BOUNDARIES = [
  '--pumpkin-500',
  '--candy-500',
  '--ecto-400',
  '--state-available',
  '--state-taken',
  '--state-invalid',
  '--state-unverified',
];

const pairs = (fgs: string[]) => fgs.flatMap((fg) => SURFACES.map((bg) => [fg, bg] as const));

const ms = (name: string) => {
  const m = /^(\d+)ms$/.exec(tokens.get(name) ?? '');
  if (!m) throw new Error(`${name} is not a millisecond value: ${tokens.get(name)}`);
  return Number(m[1]);
};

describe('WCAG contrast helper', () => {
  it('matches known reference ratios', () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrast([119, 119, 119], [255, 255, 255])).toBeCloseTo(4.48, 2);
  });

  it('is symmetric and bounded in [1, 21]', () => {
    const rgb = fc.tuple(
      fc.integer({ min: 0, max: 255 }),
      fc.integer({ min: 0, max: 255 }),
      fc.integer({ min: 0, max: 255 }),
    );
    fc.assert(
      fc.property(rgb, rgb, (a, b) => {
        const c = contrast(a, b);
        expect(c).toBeGreaterThanOrEqual(1);
        expect(c).toBeLessThanOrEqual(21 + 1e-9);
        expect(contrast(b, a)).toBeCloseTo(c, 10);
      }),
    );
  });
});

/**
 * Property 13: Contrast
 * **Validates: Requirements 1.2, 1.7, 1.8, 3.1, 3.2**
 */
describe('Property 13: Contrast (tokens.css)', () => {
  it('declares every palette token used below as hex', () => {
    for (const name of new Set([...SURFACES, ...LARGE_TEXT, ...UI_BOUNDARIES]))
      expect(() => hex(name)).not.toThrow();
  });

  it('every text token reaches 4.5:1 on every surface', () => {
    const failures = pairs(TEXT)
      .map(([fg, bg]) => ({ fg, bg, ratio: Number(ratio(fg, bg).toFixed(2)) }))
      .filter((p) => p.ratio < 4.5);
    expect(failures).toEqual([]);
  });

  it('every large-text token reaches 3:1 on every surface', () => {
    fc.assert(
      fc.property(fc.constantFrom(...pairs(LARGE_TEXT)), ([fg, bg]) => {
        expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(3);
      }),
      { numRuns: 200 },
    );
  });

  it('every UI boundary accent reaches 3:1 on every surface', () => {
    for (const [fg, bg] of pairs(UI_BOUNDARIES))
      expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it('--ink-500 and --state-unverified reach 4.5:1 on --void-700', () => {
    expect(ratio('--ink-500', '--void-700')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('--state-unverified', '--void-700')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('scale tokens (tokens.css)', () => {
  it('spacing tokens --s-1..--s-8 are positive integer multiples of 4px', () => {
    const spacing = [...tokens].filter(([name]) => /^--s-\d+$/.test(name));
    expect(spacing.map(([name]) => name)).toEqual([
      '--s-1',
      '--s-2',
      '--s-3',
      '--s-4',
      '--s-5',
      '--s-6',
      '--s-7',
      '--s-8',
    ]);
    for (const [name, value] of spacing) {
      const m = /^(\d+)px$/.exec(value);
      expect(m, `${name}: ${value}`).not.toBeNull();
      const px = Number(m![1]);
      expect(px > 0 && px % 4 === 0, `${name}: ${value}`).toBe(true);
    }
  });

  it('duration tokens strictly increase from --d-instant to --d-ritual', () => {
    const order = ['--d-instant', '--d-fast', '--d-base', '--d-slow', '--d-ritual'];
    const values = order.map(ms);
    for (let i = 1; i < values.length; i++)
      expect(values[i], order[i]).toBeGreaterThan(values[i - 1]!);
  });

  it('--stagger is positive and --stagger-max is at least --stagger', () => {
    expect(ms('--stagger')).toBeGreaterThan(0);
    expect(ms('--stagger-max')).toBeGreaterThanOrEqual(ms('--stagger'));
  });
});
