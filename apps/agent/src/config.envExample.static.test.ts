import { describe, expect, it } from 'vitest';
import {
  commentLinesAbove,
  parseEnvExample,
  purposeComment,
  readEnvExampleText,
} from './testSupport/parseEnvExample.js';

const text = readEnvExampleText();
const parsed = parseEnvExample(text);
const active = parsed.settings.filter((s) => !s.commented);

describe('.env.example structure', () => {
  it('has exactly one uncommented empty setting needing input, OPENAI_API_KEY (Req 1.1)', () => {
    // AGENT_BROWSER_PATH is intentionally blank-by-default, so only unconditional
    // "required" input is checked via the key; list the blanks for the report.
    const empty = active.filter((s) => s.value === '').map((s) => s.name);
    expect(empty).toContain('OPENAI_API_KEY');
    expect(empty.filter((n) => n !== 'AGENT_BROWSER_PATH')).toEqual(['OPENAI_API_KEY']);
  });

  it('has exactly one uncommented AGENT_MODE=playwright (Req 1.2)', () => {
    const modes = active.filter((s) => s.name === 'AGENT_MODE');
    expect(modes).toHaveLength(1);
    expect(modes[0]?.value).toBe('playwright');
  });

  it('places OPENAI_API_KEY within the first 20 non-blank lines with a URL comment directly above (Req 1.5)', () => {
    const key = active.find((s) => s.name === 'OPENAI_API_KEY');
    expect(key).toBeDefined();
    expect(key!.nonBlankIndex).toBeLessThan(20);
    const above = commentLinesAbove(parsed, key!.lineIndex);
    expect(above.some((l) => /https?:\/\/\S+/.test(l))).toBe(true);
  });

  it('gives every setting a purpose comment of at most 160 characters (Req 1.4/1.6)', () => {
    const problems: string[] = [];
    for (const s of parsed.settings) {
      const comment = purposeComment(parsed, s);
      if (comment.length === 0) problems.push(`${s.name}: no purpose comment`);
      for (const l of comment) {
        if (l.length > 160) problems.push(`${s.name}: comment line is ${l.length} chars`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('describes mock, playwright and debug, with DEV ONLY on debug (Req 1.6, 1.7)', () => {
    const mode = active.find((s) => s.name === 'AGENT_MODE')!;
    const block = commentLinesAbove(parsed, mode.lineIndex);
    const line = (m: string) => block.find((l) => new RegExp(`^\\s*${m}\\b`).test(l));
    expect(line('mock')).toBeDefined();
    expect(line('playwright')).toBeDefined();
    expect(line('debug')).toMatch(/DEV ONLY/);
    expect(line('mock')).not.toMatch(/DEV ONLY/);
    expect(line('playwright')).not.toMatch(/DEV ONLY/);
  });

  it('says .env must not be committed within the first 10 lines (Req 1.8)', () => {
    const head = parsed.lines
      .slice(0, 10)
      .filter((l) => l.trim().startsWith('#'))
      .join(' ');
    expect(head).toMatch(/(never|not|n't)\s+(be\s+)?commit/i);
  });

  it('does not mention AGENT_USE_REAL_DISPLAY (Req 2.6)', () => {
    expect(text.split('AGENT_USE_REAL_DISPLAY').length - 1).toBe(0);
  });

  it('contains no real credential values (Req 10.3)', () => {
    const key = active.find((s) => s.name === 'OPENAI_API_KEY');
    expect(key?.value).toBe('');
    expect(text).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    const secretish = active.filter(
      (s) => /(KEY|TOKEN|SECRET|PASSWORD)/.test(s.name) && s.value !== '',
    );
    expect(secretish.map((s) => s.name)).toEqual([]);
  });
});
