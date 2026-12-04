import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REPO_ROOT } from './parseEnvExample.js';

export interface ReadmeConfigRow {
  name: string;
  /** Default as written, with backticks removed; "empty" is normalised to ''. */
  default: string;
  description: string;
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

const stripTicks = (s: string): string => s.replace(/^`+|`+$/g, '').trim();

/** Parse the README table whose header is `Setting | Default | Description`. */
export function parseReadmeConfigTable(text: string): ReadmeConfigRow[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => {
    const c = splitRow(l).map((x) => x.toLowerCase());
    return l.trim().startsWith('|') && c[0] === 'setting' && c[1] === 'default';
  });
  if (start < 0) return [];
  const rows: ReadmeConfigRow[] = [];
  for (let i = start + 2; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!line.trim().startsWith('|')) break;
    const cells = splitRow(line);
    const name = stripTicks(cells[0] ?? '');
    const raw = stripTicks(cells[1] ?? '');
    rows.push({
      name,
      default: raw.toLowerCase() === 'empty' ? '' : raw,
      description: cells.slice(2).join('|').trim(),
    });
  }
  return rows;
}

export function readReadmeText(): string {
  return readFileSync(resolve(REPO_ROOT, 'README.md'), 'utf8');
}
