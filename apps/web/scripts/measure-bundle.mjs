#!/usr/bin/env node
// Measures the production bundle in dist/assets.
// Used to record budget-baseline.json (pre-redesign) and by later budget checks.
//
// Usage:
//   node scripts/measure-bundle.mjs                 # print sizes as JSON
//   node scripts/measure-bundle.mjs --write <file>  # also write them to <file>
//   node scripts/measure-bundle.mjs --dist <dir>    # measure <dir>/assets instead of dist/assets
//
// Run `vite build` first.

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const APP_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));

const CATEGORY_BY_EXT = {
  '.js': 'js',
  '.mjs': 'js',
  '.css': 'css',
  '.woff2': 'fonts',
  '.woff': 'fonts',
  '.ttf': 'fonts',
  '.otf': 'fonts',
};

function listFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...listFiles(path));
    else out.push(path);
  }
  return out;
}

/**
 * Returns raw and gzip byte sizes of JS, CSS, and font files in `<distDir>/assets`.
 * Font totals are reported both raw and gzip; the font budget is defined on raw size.
 */
export function measureBundle(distDir = join(APP_DIR, 'dist')) {
  const assetsDir = join(distDir, 'assets');
  const totals = {
    js: { raw: 0, gzip: 0 },
    css: { raw: 0, gzip: 0 },
    fonts: { raw: 0, gzip: 0 },
  };
  const files = [];

  for (const path of listFiles(assetsDir).sort()) {
    const category = CATEGORY_BY_EXT[extname(path).toLowerCase()];
    if (!category) continue;
    const content = readFileSync(path);
    const raw = content.length;
    const gzip = gzipSync(content, { level: 9 }).length;
    totals[category].raw += raw;
    totals[category].gzip += gzip;
    files.push({ file: relative(distDir, path).split('\\').join('/'), category, raw, gzip });
  }

  return { totals, files };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const distIdx = process.argv.indexOf('--dist');
  const distDir = distIdx !== -1 ? resolve(process.cwd(), process.argv[distIdx + 1]) : undefined;
  const result = measureBundle(distDir);
  const writeIdx = process.argv.indexOf('--write');
  if (writeIdx !== -1) {
    const target = process.argv[writeIdx + 1];
    if (!target) {
      console.error('--write requires a file path');
      process.exit(1);
    }
    const payload = { measuredAt: new Date().toISOString(), unit: 'bytes', ...result };
    writeFileSync(resolve(process.cwd(), target), JSON.stringify(payload, null, 2) + '\n');
  }
  console.log(JSON.stringify(result.totals, null, 2));
}
