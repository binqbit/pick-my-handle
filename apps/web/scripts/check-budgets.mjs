#!/usr/bin/env node
// Checks the production bundle against the redesign budgets (Requirement 15.2)
// and verifies that late-journey pages and the atmosphere engine are split into
// their own chunks (Requirements 15.9, 15.10).
//
// Budgets, measured as "added" bytes versus budget-baseline.json (pre-redesign build):
//   Initial JS  <= 25 KB gzip
//   CSS         <= 45 KB gzip
//   Fonts       <= 140 KB raw (font files are already compressed; the budget is on file size)
// 1 KB = 1024 bytes.
//
// Initial JS is the JavaScript loaded on first paint: the entry chunk plus every chunk
// it statically imports, recursively. It is read from dist/.vite/manifest.json
// (requires `build.manifest: true` in vite.config.ts) by following `imports` from the
// `isEntry` chunk. `dynamicImports` (lazy chunks) are excluded.
// The pre-redesign build emitted a single JS file, so its initial JS equals
// budget-baseline.json `totals.js.gzip`.
// "All JS" (every emitted chunk, lazy ones included) is printed for information only.
//
// Usage: vite build && node scripts/check-budgets.mjs [--dist <dir>]
// Exits 1 if any budget or chunk check fails.

import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { measureBundle } from './measure-bundle.mjs';

const APP_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const KB = 1024;

// Each module must be emitted as its own JS chunk (Vite names lazy chunks after the source file).
// A name marker in the entry chunk is not a reliable signal: the entry calls
// `m.createAtmosphereEngine` on the lazily loaded module, so property names stay in index-*.js.
const SEPARATE_CHUNKS = [
  { name: 'Brand page', prefix: 'BrandPage-' },
  { name: 'Security page', prefix: 'SecurityPage-' },
  { name: 'Registry page', prefix: 'RegistryPage-' },
  { name: 'Atmosphere engine', prefix: 'engine-' },
];

const fmtKB = (bytes) => `${(bytes / KB).toFixed(2)} KB`;

function pad(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((c, i) => String(c).padEnd(widths[i])).join('  ')).join('\n');
}

/** Returns the JS files (relative to distDir) of the entry chunk and its static imports. */
function initialJsFiles(distDir) {
  const manifest = JSON.parse(readFileSync(join(distDir, '.vite', 'manifest.json'), 'utf8'));
  const entries = Object.keys(manifest).filter((k) => manifest[k].isEntry);
  if (entries.length === 0) throw new Error('No entry chunk in dist/.vite/manifest.json');
  const seen = new Set();
  const files = new Set();
  const visit = (key) => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) return;
    if (chunk.file.endsWith('.js')) files.add(chunk.file);
    for (const dep of chunk.imports ?? []) visit(dep);
  };
  entries.forEach(visit);
  return [...files].sort();
}

const gzipOf = (path) => gzipSync(readFileSync(path), { level: 9 }).length;

function main() {
  const distIdx = process.argv.indexOf('--dist');
  const distDir =
    distIdx !== -1 ? resolve(process.cwd(), process.argv[distIdx + 1]) : join(APP_DIR, 'dist');
  const baseline = JSON.parse(readFileSync(join(APP_DIR, 'budget-baseline.json'), 'utf8'));
  const current = measureBundle(distDir);
  const initialFiles = initialJsFiles(distDir);
  const initialJsGzip = initialFiles.reduce((sum, f) => sum + gzipOf(join(distDir, f)), 0);
  let failed = false;

  const budgets = [
    // Pre-redesign build had one JS file, so baseline initial JS = baseline total JS.
    {
      metric: 'Initial JS (gzip)',
      base: baseline.totals.js.gzip,
      now: initialJsGzip,
      budget: 25 * KB,
    },
    {
      metric: 'CSS (gzip)',
      base: baseline.totals.css.gzip,
      now: current.totals.css.gzip,
      budget: 45 * KB,
    },
    {
      metric: 'Fonts (raw)',
      base: baseline.totals.fonts.raw,
      now: current.totals.fonts.raw,
      budget: 140 * KB,
    },
    {
      metric: 'All JS (gzip)',
      base: baseline.totals.js.gzip,
      now: current.totals.js.gzip,
      budget: null,
    },
  ];

  console.log('Bundle budgets (1 KB = 1024 bytes; added = current - baseline)\n');
  const rows = [['Metric', 'Baseline', 'Current', 'Added', 'Budget', 'Result']];
  for (const b of budgets) {
    const added = b.now - b.base;
    let result = 'info';
    if (b.budget !== null) {
      const ok = added <= b.budget;
      if (!ok) failed = true;
      result = ok ? 'PASS' : 'FAIL';
    }
    rows.push([
      b.metric,
      fmtKB(b.base),
      fmtKB(b.now),
      fmtKB(added),
      b.budget === null ? '-' : fmtKB(b.budget),
      result,
    ]);
  }
  console.log(pad(rows));

  console.log('\nInitial JS files\n');
  console.log(initialFiles.map((f) => `  ${f}  ${fmtKB(gzipOf(join(distDir, f)))}`).join('\n'));

  console.log('\nChunk splitting\n');
  const assetsDir = join(distDir, 'assets');
  const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  const chunkRows = [['Chunk', 'File', 'Result']];
  for (const c of SEPARATE_CHUNKS) {
    const file = jsFiles.find((f) => f.startsWith(c.prefix));
    const result = file ? 'PASS' : 'FAIL (no separate chunk)';
    if (!file) failed = true;
    chunkRows.push([c.name, file ?? '-', result]);
  }
  console.log(pad(chunkRows));

  console.log('\nLargest files\n');
  const fileRows = [['File', 'Raw', 'Gzip']];
  for (const f of [...current.files].sort((a, b) => b.gzip - a.gzip).slice(0, 10)) {
    fileRows.push([f.file, fmtKB(f.raw), fmtKB(f.gzip)]);
  }
  console.log(pad(fileRows));

  console.log(failed ? '\nBudget check FAILED' : '\nBudget check passed');
  process.exit(failed ? 1 : 0);
}

main();
