/**
 * Bug condition exploration (agent-compliance-alignment, Property 1): no evasion dependency.
 *
 * Static checks over the agent sources. EXPECTED TO FAIL on the unfixed code
 * (stealth Playwright fork + stealth.ts + human-like input helpers + random pacing).
 *
 * **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5**
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = dirname(fileURLToPath(import.meta.url));
const PKG = join(SRC, '..', 'package.json');
const SELF = basename(fileURLToPath(import.meta.url));

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (name.endsWith('.ts') && name !== SELF) out.push(p);
  }
  return out;
}

const DRIVER = 'patch' + 'right';
const IMPORT_DRIVER = new RegExp(`from\\s+['"]${DRIVER}['"]|import\\(\\s*['"]${DRIVER}['"]\\s*\\)`);
const IMPORT_STEALTH = /from\s+['"]\.\/stealth\.js['"]|import\(\s*['"]\.\/stealth\.js['"]\s*\)/;
const HUMAN_HELPERS = new RegExp(
  ['human' + 'Click', 'human' + 'Type', 'human' + 'Pause'].map((n) => `\\b${n}\\b`).join('|'),
);

function offenders(re: RegExp): string[] {
  return tsFiles(SRC)
    .filter((f) => re.test(readFileSync(f, 'utf8')))
    .map((f) => relative(SRC, f));
}

describe('Property 1 (static): the agent ships no evasion dependency', () => {
  it('apps/agent/package.json does not depend on the stealth driver', () => {
    const pkg = JSON.parse(readFileSync(PKG, 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
    expect(Object.keys(deps)).not.toContain(DRIVER);
  });

  it('no source file imports the stealth driver', () => {
    expect(offenders(IMPORT_DRIVER)).toEqual([]);
  });

  it('no source file imports ./stealth.js', () => {
    expect(offenders(IMPORT_STEALTH)).toEqual([]);
  });

  it('no human-imitation input helpers exist', () => {
    expect(offenders(HUMAN_HELPERS)).toEqual([]);
  });

  it('planner prompt for goal=brand forbids security changes and account deletion', () => {
    const src = readFileSync(join(SRC, 'pipeline', 'decision', 'planner.ts'), 'utf8').replace(
      /'\s*\+\s*\n\s*'/g,
      '',
    );
    const m = src.match(/If goal="brand"[\s\S]*?(?=If the input has "userInstruction")/);
    expect(m).not.toBeNull();
    const brand = m![0];
    expect(brand).toMatch(/MUST NOT change the password/);
    for (const word of [
      'e-mail',
      'phone number',
      'two-factor',
      '2FA',
      'security setting',
      'delete the account',
    ]) {
      expect(brand).toContain(word);
    }
  });

  it('pipeline.ts has no random pacing (Math.random())', () => {
    const src = readFileSync(join(SRC, 'pipeline', 'decision', 'pipeline.ts'), 'utf8');
    expect(src).not.toMatch(/Math\.random\(\)/);
  });
});
