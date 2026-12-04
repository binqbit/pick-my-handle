/**
 * Static audit of production sources (browser-session-reliability, task 12.1).
 *
 * Scans production files under apps/agent/src (and apps/web/src for iframes)
 * and asserts the absence of forbidden patterns:
 *  - a `--no-sandbox` string literal used as a launch arg (Req 1.4);
 *  - `element.click()` / `dispatchEvent` for manual input in screencast.ts and
 *    server.ts (manual input must only use CDP `Input.*` events, Req 5.10);
 *  - `route.fulfill` / `.fulfill(` anywhere (Req 9.2, 9.3);
 *  - `newContext(` for Workspace profiles anywhere in sandbox/ (Req 6.4);
 *  - iframes embedding target sites, or request interception via `.route(`
 *    that could rewrite response bodies (Req 9.2, 10.2).
 *
 * Comments are stripped before matching so documentation that names the
 * forbidden APIs does not count as a violation.
 *
 * **Validates: Requirements 1.4, 5.10, 6.4, 9.2, 9.3, 10.2**
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SANDBOX = dirname(fileURLToPath(import.meta.url));
const AGENT_SRC = join(SANDBOX, '..');
const WEB_ROOT = join(AGENT_SRC, '..', '..', 'web');
const WEB_SRC = join(WEB_ROOT, 'src');

const isTest = (name: string): boolean => /\.(test|spec)\.(ts|tsx)$/.test(name);

function productionFiles(dir: string, exts: RegExp): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules' || name === 'test' || name === '__tests__') continue;
      out.push(...productionFiles(p, exts));
    } else if (exts.test(name) && !isTest(name)) {
      out.push(p);
    }
  }
  return out;
}

/** Removes block comments and `//` line comments (not `://` inside URLs). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
}

interface Hit {
  file: string;
  line: number;
  text: string;
}

function scan(
  files: string[],
  re: RegExp,
  root: string,
  allow?: (line: string, file: string) => boolean,
): Hit[] {
  const hits: Hit[] = [];
  for (const f of files) {
    const lines = stripComments(readFileSync(f, 'utf8')).split('\n');
    lines.forEach((text, i) => {
      if (re.test(text) && !(allow?.(text, relative(root, f)) ?? false)) {
        hits.push({ file: relative(root, f), line: i + 1, text: text.trim() });
      }
    });
  }
  return hits;
}

const agentFiles = productionFiles(AGENT_SRC, /\.ts$/);
const sandboxFiles = productionFiles(SANDBOX, /\.ts$/);
const webFiles = [
  ...productionFiles(WEB_SRC, /\.(ts|tsx|html)$/),
  ...(existsSync(join(WEB_ROOT, 'index.html')) ? [join(WEB_ROOT, 'index.html')] : []),
];

describe('static audit: forbidden patterns are absent from production code', () => {
  it('scans a non-empty set of production files', () => {
    expect(agentFiles.length).toBeGreaterThan(0);
    expect(agentFiles.some((f) => f.endsWith(join('sandbox', 'screencast.ts')))).toBe(true);
    expect(agentFiles.some((f) => isTest(f))).toBe(false);
  });

  it('no `--no-sandbox` string literal is used as a launch arg (Req 1.4)', () => {
    // Allowed: the read-only diagnostic in manager.ts that *detects* whether
    // Playwright added the flag (`args.includes('--no-sandbox')`).
    const hits = scan(agentFiles, /['"`]--no-sandbox['"`]/, AGENT_SRC, (line) =>
      /\.includes\(\s*['"`]--no-sandbox['"`]\s*\)/.test(line),
    );
    expect(hits).toEqual([]);
  });

  it('screencast.ts and server.ts never use element.click()/dispatchEvent for manual input (Req 5.10)', () => {
    const inputFiles = agentFiles.filter(
      (f) => f.endsWith(join('sandbox', 'screencast.ts')) || f === join(AGENT_SRC, 'server.ts'),
    );
    expect(inputFiles.length).toBe(2);
    // `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` do not match `\bdispatchEvent\s*\(`.
    expect(scan(inputFiles, /\.click\s*\(|\bdispatchEvent\s*\(/, AGENT_SRC)).toEqual([]);
  });

  it('dispatchEvent is only used for agent-driven native <select> change in browserSandbox.ts', () => {
    // Allowed: browserSandbox.ts applyFormAction fires `change` after the agent
    // selects a native <option>. That is agent automation, not manual input.
    const hits = scan(
      agentFiles,
      /\bdispatchEvent\s*\(/,
      AGENT_SRC,
      (line, file) =>
        file === join('sandbox', 'browserSandbox.ts') &&
        /dispatchEvent\(\s*['"]change['"]\s*\)/.test(line),
    );
    expect(hits).toEqual([]);
  });

  it('no route.fulfill / .fulfill( anywhere in production code (Req 9.2, 9.3)', () => {
    expect(scan(agentFiles, /route\.fulfill|\.fulfill\s*\(/, AGENT_SRC)).toEqual([]);
  });

  it('Workspace profiles never use newContext( anywhere in sandbox/ (Req 6.4)', () => {
    expect(scan(sandboxFiles, /\bnewContext\s*\(/, AGENT_SRC)).toEqual([]);
  });

  it('no request interception via .route( that could rewrite bodies (Req 9.2, 10.2)', () => {
    expect(
      scan(
        agentFiles,
        /\.(route|routeFromHAR|routeWebSocket)\s*\(|setRequestInterception|Fetch\.enable/,
        AGENT_SRC,
      ),
    ).toEqual([]);
  });

  it('no <iframe> embedding target sites in agent or web production code (Req 10.2)', () => {
    expect(scan(agentFiles, /<iframe\b/i, AGENT_SRC)).toEqual([]);
    expect(scan(webFiles, /<iframe\b|createElement\(\s*['"]iframe['"]\s*\)/i, WEB_ROOT)).toEqual(
      [],
    );
  });
});
