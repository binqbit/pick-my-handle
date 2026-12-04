import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Property 14: Focus.
// Every interactive element has a visible focus indicator with at least 3:1
// contrast against adjacent colours.
// **Validates: Requirements 14.11**

// Vitest runs from apps/web; CSS imports are stubbed, so read the file directly.
const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');

const SURFACES = [
  '--void-950',
  '--void-900',
  '--void-850',
  '--void-800',
  '--void-700',
  '--void-600',
];

type Rgb = [number, number, number]; // sRGB channels in 0..1

/** Collects `--name: value;` declarations from the first block opened by `selector {`. */
function declarations(selector: RegExp): Map<string, string> {
  const start = css.search(selector);
  if (start < 0) throw new Error(`no block matching ${selector}`);
  const open = css.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (; end < css.length; end++) {
    if (css[end] === '{') depth++;
    else if (css[end] === '}' && --depth === 0) break;
  }
  const body = css.slice(open + 1, end).replace(/\/\*[\s\S]*?\*\//g, '');
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}

function resolveVar(decls: Map<string, string>, name: string, seen = new Set<string>()): string {
  const value = decls.get(name);
  if (value === undefined) throw new Error(`${name} is not declared`);
  const ref = value.match(/^var\((--[\w-]+)\)$/);
  if (!ref) return value;
  if (seen.has(name)) throw new Error(`cycle at ${name}`);
  seen.add(name);
  return resolveVar(decls, ref[1]!, seen);
}

function hexToRgb(hex: string): Rgb {
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) throw new Error(`not a 6-digit hex colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => c / 255) as Rgb;
}

/** OKLCH to gamma-encoded sRGB, clamped to the gamut (what a browser paints). */
function oklchToRgb(value: string): Rgb {
  const m = value.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/);
  if (!m) throw new Error(`not an oklch() colour: ${value}`);
  const [L, C, H] = m.slice(1).map(Number) as [number, number, number];
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
  ];
  return linear.map((c) => {
    const x = Math.min(1, Math.max(0, c));
    return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  }) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const hexRoot = declarations(/:root\s*{/);
const oklchRoot = declarations(/@supports\s*\(color:\s*oklch\(0 0 0\)\)\s*{\s*:root\s*{/);
const highContrast = declarations(/@media\s*\(prefers-contrast:\s*more\)\s*{\s*:root\s*{/);

/** Palettes a browser may paint: hex fallback, and OKLCH layered over it. */
const palettes: Array<[string, (name: string) => Rgb]> = [
  ['hex fallback', (name) => hexToRgb(resolveVar(hexRoot, name))],
  [
    'oklch',
    (name) => {
      const merged = new Map([...hexRoot, ...oklchRoot]);
      const value = resolveVar(merged, name);
      return value.startsWith('#') ? hexToRgb(value) : oklchToRgb(value);
    },
  ],
];

describe('focus indicator tokens', () => {
  it('points --focus-ring at --ecto-400', () => {
    expect(hexRoot.get('--focus-ring')).toBe('var(--ecto-400)');
  });

  it('declares a focus ring at least 2px wide that high-contrast mode does not shrink', () => {
    const px = (v: string | undefined) => Number(v?.match(/^([\d.]+)px$/)?.[1] ?? NaN);
    expect(px(hexRoot.get('--focus-ring-width'))).toBeGreaterThanOrEqual(2);
    if (highContrast.has('--focus-ring-width')) {
      expect(px(highContrast.get('--focus-ring-width'))).toBeGreaterThanOrEqual(2);
    }
  });

  it('does not override surface or ring colours in high-contrast mode', () => {
    for (const name of [...SURFACES, '--focus-ring', '--ecto-400']) {
      expect(highContrast.has(name), name).toBe(false);
    }
  });

  for (const [label, colour] of palettes) {
    it.each(SURFACES)(`--focus-ring has >= 3:1 contrast on %s (${label})`, (surface) => {
      const ratio = contrast(colour('--focus-ring'), colour(surface));
      expect(ratio, `${surface}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3);
    });
  }
});
