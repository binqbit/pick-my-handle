import type { Handle } from './types.js';

/**
 * How the user's search input is interpreted.
 *   username    — a single token; a concrete handle to check directly
 *   brandName   — a few words that read as a brand; generate handle variants
 *   description — a longer phrase describing the brand; derive candidate handles
 */
export type InputKind = 'username' | 'brandName' | 'description';

export interface Classification {
  kind: InputKind;
  /** Word tokens detected in the raw input (letters/digits groups). */
  tokens: string[];
  /** Normalized single-token handle when kind === "username". */
  normalized?: string;
}

/**
 * Split raw input into word tokens. Unicode-aware: matches letters of ANY
 * script (Cyrillic, etc.) and digits — not just Latin — so a non-Latin brand
 * name/description is tokenized rather than collapsing to zero tokens.
 */
function tokenize(raw: string): string[] {
  return (raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => t.toLowerCase());
}

/** Count whitespace-separated words in the raw input. */
function wordCount(raw: string): number {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  return parts.length;
}

/** True when every word is plain ASCII (letters/digits, optional -/_), i.e. English-ish. */
function isAsciiWords(raw: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9 _-]*$/.test(raw.trim());
}

/**
 * Classify the raw search input into one of three kinds.
 *
 * Heuristics (deterministic):
 *   - already a single token (possibly with - or _ separators, no spaces) => username
 *   - 2–3 word tokens => brandName
 *   - 4+ word tokens  => description
 *
 * @postcondition kind is always one of the three; tokens reflect the input.
 */
export function classifyInput(raw: string): Classification {
  const trimmed = raw.trim();
  const tokens = tokenize(trimmed);

  if (trimmed.length === 0) {
    return { kind: 'username', tokens, normalized: '' };
  }

  // Decide by the number of whitespace-separated WORDS (script-agnostic), so a
  // brand name / description in any language is routed correctly.
  const words = wordCount(trimmed);

  // A single word with no whitespace is a concrete handle. Dashes and
  // underscores are allowed separators within a handle (e.g. "night_jar").
  if (words <= 1) {
    return { kind: 'username', tokens, normalized: trimmed.toLowerCase() };
  }
  // 2–3 ENGLISH (ASCII) words read as a brand name — combos are generated
  // deterministically (concat / dash / underscore). Non-English words, or 4+
  // words (a description), go to the agent instead.
  if (words <= 3 && isAsciiWords(trimmed)) {
    return { kind: 'brandName', tokens };
  }
  return { kind: 'description', tokens };
}

/** Common, short, low-signal words dropped when deriving a handle from a description. */
const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'for',
  'to',
  'of',
  'in',
  'on',
  'with',
  'your',
  'our',
  'we',
  'app',
  'platform',
  'service',
  'company',
  'brand',
  'that',
  'this',
  'is',
  'are',
  'be',
  'by',
  'it',
  'makes',
  'make',
  'making',
  'helps',
  'help',
]);

/** Dedupe preserving order. */
function uniq(xs: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of xs) {
    if (x && !seen.has(x)) {
      seen.add(x);
      out.push(x);
    }
  }
  return out;
}

/** Keep only ASCII letters/digits — social handles can't use other scripts. */
function asciiOnly(token: string): string {
  return token.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

/**
 * Generate deterministic handle candidates from classified input.
 *
 * - username:    the token itself, plus a couple of safe fallbacks.
 * - brandName:   joining styles (concat / underscore / dash) + a few affixes.
 * - description: pick the most "brandable" tokens (drop stopwords), then apply
 *                the same joining styles.
 *
 * @postcondition returns a de-duplicated list of lowercase handles (empty when
 * no ASCII handle can be built from non-Latin input).
 */
export function generateCandidates(input: Classification, raw: string): Handle[] {
  const salient =
    input.kind === 'description'
      ? input.tokens.filter((t) => !STOPWORDS.has(t)).slice(0, 3)
      : input.tokens;

  // Deterministic generation can only build ASCII handles. Non-Latin tokens are
  // dropped here; the LLM suggester (when available) romanizes them instead.
  const base = salient.map(asciiOnly).filter(Boolean);

  // Nothing usable deterministically (e.g. a non-Latin brand) -> no local
  // candidates; the UI should rely on agent/LLM suggestions.
  if (base.length === 0 && input.kind !== 'username') {
    return [];
  }

  if (input.kind === 'username') {
    // Preserve the user's exact handle (keeping - and _), plus safe fallbacks.
    // A username may legitimately contain - or _, so sanitize but keep those.
    const one = (input.normalized ?? raw.trim().toLowerCase())
      .replace(/\s+/g, '')
      .replace(/[^a-z0-9_-]/gi, '');
    if (!one) return []; // non-ASCII single word -> no deterministic handle
    const concat = base.join('');
    return uniq([
      one,
      concat,
      `${concat}app`,
      `get${concat}`,
      `${concat}hq`,
      `the${concat}`,
    ]).filter(Boolean);
  }
  if (base.length <= 1) {
    const one = (base[0] ?? raw.trim().toLowerCase()).replace(/\s+/g, '');
    return uniq([one, `${one}app`, `get${one}`, `${one}hq`, `the${one}`]).filter(Boolean);
  }

  const concat = base.join('');
  const dash = base.join('-');
  const underscore = base.join('_');

  // Brand name: ONLY the composition variants, in order — no added words.
  if (input.kind === 'brandName') {
    return uniq([concat, dash, underscore]).filter(Boolean);
  }

  // Description: compositions plus a few brandable fallbacks for variety.
  const initials = base.map((t) => t[0] ?? '').join('');
  const firstPlusRest =
    base[0] +
    base
      .slice(1)
      .map((t) => t[0] ?? '')
      .join('');
  return uniq([
    concat,
    dash,
    underscore,
    `${concat}app`,
    `${concat}hq`,
    `get${concat}`,
    `the${concat}`,
    firstPlusRest,
    initials.length >= 2 ? initials : '',
  ]).filter(Boolean);
}
