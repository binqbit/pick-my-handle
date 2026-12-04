import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Static audit of every stylesheet under src/ for the motion rules.
// **Validates: Requirements 3.3, 3.8, 14.2, 14.3, 14.9, 15.1**

// Vitest runs from apps/web; CSS imports are stubbed, so read the files directly.
const SRC = resolve(process.cwd(), 'src');

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return cssFiles(p);
    return e.name.endsWith('.css') ? [p] : [];
  });
}

interface StyleRule {
  selectors: string[];
  body: string;
  /** Enclosing at-rule preludes, outermost first. */
  context: string[];
}

interface Keyframes {
  name: string;
  body: string;
}

/** Splits on commas outside parentheses and brackets. */
function splitList(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out.map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
}

function parse(source: string): { rules: StyleRule[]; keyframes: Keyframes[] } {
  const rules: StyleRule[] = [];
  const keyframes: Keyframes[] = [];
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@(layer|import)[^{;]*;/g, '');
  const walk = (s: string, context: string[]) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf('{', i);
      if (open < 0) return;
      const prelude = s
        .slice(i, open)
        .replace(/^[\s;}]+/, '')
        .trim();
      let depth = 1;
      let j = open + 1;
      for (; j < s.length && depth; j++) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
      }
      const body = s.slice(open + 1, j - 1);
      const kf = prelude.match(/^@keyframes\s+([\w-]+)/);
      if (kf) keyframes.push({ name: kf[1]!, body });
      else if (prelude.startsWith('@')) walk(body, [...context, prelude]);
      else rules.push({ selectors: splitList(prelude), body, context });
      i = j;
    }
  };
  walk(css, []);
  return { rules, keyframes };
}

const sheets = cssFiles(SRC).map((file) => ({
  file: relative(SRC, file),
  ...parse(readFileSync(file, 'utf8')),
}));

const isInfinite = (body: string) => /animation(-iteration-count)?\s*:[^;]*\binfinite\b/.test(body);
/** The override actually stops the loop on that element. */
const stopsLoop = (body: string) =>
  /animation\s*:\s*none\b/.test(body) ||
  /animation-iteration-count\s*:\s*1\b/.test(body) ||
  /display\s*:\s*none\b/.test(body);

const inOsReduce = (r: StyleRule) =>
  r.context.some((c) => /prefers-reduced-motion:\s*reduce/.test(c));
const OS_ROOT = ":root:not([data-motion='full'])";
const APP_ROOT = ":root[data-motion='reduce']";

/** Last compound of a selector, with any pseudo-element split off. */
function target(sel: string): { compound: string; pseudo: string } {
  const compound =
    sel
      .split(/\s*[\s>+~]\s*/)
      .filter(Boolean)
      .pop() ?? '';
  const m = compound.match(/^(.*?)(::?(?:before|after))?$/);
  return { compound: m?.[1] ?? compound, pseudo: m?.[2]?.replace(/^:+/, '::') ?? '' };
}
const classes = (s: string): string[] => s.match(/\.[\w-]+/g) ?? [];
const block = (cls: string) => cls.split('__')[0]!;

/**
 * An override selector covers an animated selector when it targets the same
 * element class (and pseudo-element), or when its target has no class (`*`,
 * `span`) and an ancestor class belongs to the same BEM block as the animated
 * element (`.atmo *` covers `.atmo__fog--a`; `.ui-presence__orb > span`
 * covers the orb's `.ui-presence__halo` span).
 */
function covers(override: string, animated: string): boolean {
  const o = target(override);
  const a = target(animated);
  if (o.pseudo !== a.pseudo) return false;
  const own = classes(o.compound);
  if (own.length === 0) {
    const ancestors = classes(
      override.slice(0, override.length - o.compound.length - o.pseudo.length),
    );
    return ancestors.some((c) => classes(animated).some((x) => block(x) === block(c)));
  }
  const key = classes(a.compound).pop();
  return key !== undefined && own.includes(key);
}

/**
 * Permitted infinite loops (Requirement 3.8): ambient atmosphere, agent
 * presence, and live / loading / working indicators. Each entry names why.
 */
const ALLOWED_LOOPS: Array<[RegExp, string]> = [
  [/^\.atmo__/, 'atmosphere layers'],
  [/^\.atmo\[data-pulse\]/, 'atmosphere fog pulse while connecting'],
  [/^\.pmh-bg::before$|^\.pmh-particle$/, 'legacy atmosphere'],
  [/^\.launch-sigil$/, 'ambient ritual ring behind the Register grid'],
  [/^\.m-flicker/, 'candle flicker primitive (ambient, >= 3 s cycle)'],
  [/^\.ui-presence\[data-status='(online|connecting)'\]/, 'agent presence online / connecting'],
  [/^\.pmh-(agent-dot|chat-presence)\.(online|connecting) \.dot$/, 'legacy agent presence'],
  [/^\.pmh-sv-dot\[data-on='true'\]$/, 'live sandbox connection dot'],
  [/^\.ui-badge__dot::after$/, 'LIVE badge dot'],
  [/^\.m-typewriter-caret$/, 'caret while the agent is typing'],
  [/^\.ui-chat__d$|^\.pmh-chat-bubble\.typing \.d$/, 'agent typing indicator'],
  [/^\.ui-skeleton::after$|^\.pmh-skel-line$/, 'loading skeleton'],
  [/^\.ui-flame-spinner__(ring|flame)$|^\.pmh-sv-spinner$|^\.spin$/, 'loading spinner'],
  [/^\.search-hero__rune-ring$/, 'search running indicator'],
  [/^\.prep-cauldron__bubble$/, 'live form-progress indicator'],
  [/^\.ui-pipe\[data-status='(working|waitingForAgent|needsHuman)'\]/, 'pipeline live status'],
  [/^\.ui-attention__beacon::after$/, 'needsHuman beacon'],
  [/^\.pmh-(queue-item\.needs-human|pipe-card\.needsHuman)::after$/, 'legacy needsHuman beacon'],
  [
    /^\.ui-spirit\[data-idle='(bob|drift|pulse)'\] \.ui-spirit__glyph$/,
    'SpiritCard idle (design Idle column)',
  ],
];

const infiniteLoops = sheets.flatMap(({ file, rules }) =>
  rules
    .filter((r) => isInfinite(r.body) && !r.selectors.some((s) => s.includes('data-motion')))
    .flatMap((r) => r.selectors.map((selector) => ({ file, selector, body: r.body }))),
);

describe('motion audit', () => {
  it('finds the stylesheets and their loops', () => {
    expect(sheets.length).toBeGreaterThan(10);
    expect(infiniteLoops.length).toBeGreaterThan(10);
  });

  it('keeps @keyframes on compositor properties (no width/height/top/left/box-shadow)', () => {
    const banned =
      /^(width|height|min-width|max-width|min-height|max-height|inline-size|block-size|top|left|right|bottom|inset(-[\w-]+)?|margin(-[\w-]+)?|padding(-[\w-]+)?|box-shadow)$/;
    const offenders = sheets.flatMap(({ file, keyframes }) =>
      keyframes.flatMap((k) =>
        [...k.body.matchAll(/([a-z-]+)\s*:/g)]
          .map((m) => m[1]!)
          .filter((p) => banned.test(p))
          .map((p) => `${file} @keyframes ${k.name}: ${p}`),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it('runs infinite loops only for atmosphere, presence, and live indicators', () => {
    const unexpected = infiniteLoops
      .filter(({ selector }) => !ALLOWED_LOOPS.some(([re]) => re.test(selector)))
      .map(({ file, selector }) => `${file}: ${selector}`);
    expect(unexpected).toEqual([]);
  });

  it('never loops faster than 3 cycles per second', () => {
    const tooFast = infiniteLoops.flatMap(({ file, selector, body }) => {
      const decl = body.match(/animation\s*:([^;]*\binfinite\b[^;]*)/)?.[1] ?? '';
      const t = decl.match(/(?:^|\s)(\d*\.?\d+)(ms|s)\b/);
      if (!t) return [];
      const ms = Number(t[1]) * (t[2] === 's' ? 1000 : 1);
      return ms < 334 ? [`${file}: ${selector} (${ms}ms)`] : [];
    });
    expect(tooFast).toEqual([]);
  });

  it('stops every infinite loop in its own file under both reduced-motion paths', () => {
    const missing: string[] = [];
    for (const { file, rules } of sheets) {
      const os = rules.filter((r) => inOsReduce(r) && stopsLoop(r.body));
      const app = rules.filter((r) => stopsLoop(r.body));
      for (const loop of infiniteLoops.filter((l) => l.file === file)) {
        const osOk = os.some((r) =>
          r.selectors.some(
            (s) => s.startsWith(OS_ROOT) && covers(s.slice(OS_ROOT.length).trim(), loop.selector),
          ),
        );
        const appOk = app.some((r) =>
          r.selectors.some(
            (s) => s.startsWith(APP_ROOT) && covers(s.slice(APP_ROOT.length).trim(), loop.selector),
          ),
        );
        if (!osOk) missing.push(`${file}: ${loop.selector} (OS prefers-reduced-motion)`);
        if (!appOk) missing.push(`${file}: ${loop.selector} (data-motion='reduce')`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('has a global safety net in motion.css that stops repeats but leaves transitions', () => {
    const motion = sheets.find((s) => s.file.replace(/\\/g, '/') === 'styles/motion.css')!;
    const net = motion.rules.filter((r) =>
      /animation-iteration-count\s*:\s*1\s*!important/.test(r.body),
    );
    const universal = (root: string) =>
      net.some(
        (r) =>
          r.context.some((c) => /^@layer utilities/.test(c)) &&
          [`${root} *`, `${root} *::before`, `${root} *::after`].every((s) =>
            r.selectors.includes(s),
          ) &&
          (root === APP_ROOT || inOsReduce(r)),
      );
    expect(universal(OS_ROOT), 'OS reduced-motion net').toBe(true);
    expect(universal(APP_ROOT), "data-motion='reduce' net").toBe(true);
    for (const r of net) {
      expect(r.body).not.toMatch(/transition/);
      expect(r.body).not.toMatch(/animation(-duration)?\s*:/);
    }
  });

  it('zeroes stagger and spatial motion under both reduced-motion paths', () => {
    const tokens = sheets
      .find((s) => s.file.replace(/\\/g, '/') === 'styles/motion.css')!
      .rules.filter(
        (r) =>
          /--stagger:\s*0ms/.test(r.body) &&
          /--stagger-max:\s*0ms/.test(r.body) &&
          /--motion-k:\s*0/.test(r.body),
      );
    expect(tokens.some((r) => inOsReduce(r) && r.selectors.includes(OS_ROOT))).toBe(true);
    expect(tokens.some((r) => r.selectors.includes(APP_ROOT))).toBe(true);
  });

  it('leaves no blanket rule that kills every transition under reduced motion', () => {
    const blanket = sheets.flatMap(({ file, rules }) =>
      rules
        .filter((r) => inOsReduce(r) && /transition\s*:\s*none\s*!important/.test(r.body))
        .filter((r) => r.selectors.some((s) => s === '*' || s.endsWith(' *')))
        .map((r) => `${file}: ${r.selectors.join(', ')}`),
    );
    expect(blanket).toEqual([]);
  });
});
