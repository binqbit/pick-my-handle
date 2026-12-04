import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyDocumentLang, primaryLanguage } from './documentLang.js';

// Vitest runs from apps/web; CSS imports are stubbed, so read the files directly.
const readStyle = (name: string) =>
  readFileSync(resolve(process.cwd(), 'src/styles', name), 'utf8');

describe('primaryLanguage', () => {
  it('returns the lower-cased primary subtag', () => {
    expect(primaryLanguage('uk-UA')).toBe('uk');
    expect(primaryLanguage('RU')).toBe('ru');
    expect(primaryLanguage('pt_BR')).toBe('pt');
    expect(primaryLanguage('zh-Hant-TW')).toBe('zh');
  });

  it('falls back to "en" for missing or malformed tags', () => {
    expect(primaryLanguage(undefined)).toBe('en');
    expect(primaryLanguage('')).toBe('en');
    expect(primaryLanguage('*')).toBe('en');
    expect(primaryLanguage('1x-foo')).toBe('en');
  });
});

describe('applyDocumentLang', () => {
  it('sets <html lang> from navigator.language', () => {
    expect(applyDocumentLang(document, { language: 'uk-UA' })).toBe('uk');
    expect(document.documentElement.lang).toBe('uk');
    applyDocumentLang(document, { language: 'en-US' });
    expect(document.documentElement.lang).toBe('en');
  });
});

describe('fonts.css', () => {
  const css = readStyle('fonts.css');
  const tokens = readStyle('tokens.css');

  it('uses font-display: swap on every web font face', () => {
    const faces = css.match(/@font-face\s*{[^}]*}/g) ?? [];
    const webFaces = faces.filter((f) => f.includes('url('));
    expect(webFaces.length).toBeGreaterThan(0);
    for (const face of webFaces) expect(face).toContain('font-display: swap');
  });

  it('switches headings to Inter 800 under :lang(uk) and :lang(ru)', () => {
    const rule = css.match(/:lang\(uk\),\s*:lang\(ru\)\s*{([^}]*)}/)?.[1] ?? '';
    expect(rule).toContain('--font-heading: var(--font-body)');
    expect(rule).toContain('--fw-heading: 800');
  });

  it('keeps display text at 20px or more', () => {
    expect(tokens).toMatch(/--fs-display:\s*max\(20px,/);
  });
});
