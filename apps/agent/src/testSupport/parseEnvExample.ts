import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface EnvExampleSetting {
  name: string;
  /** '' for an empty setting, otherwise the value shown on the line. */
  value: string;
  /** True for a commented-out setting such as `# NAME=value`. */
  commented: boolean;
  /** Index into `lines`. */
  lineIndex: number;
  /** Index counting only non-blank lines (0-based). */
  nonBlankIndex: number;
}

export interface ParsedEnvExample {
  lines: string[];
  settings: EnvExampleSetting[];
}

const ASSIGNMENT = /^(#\s*)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

export function parseEnvExample(text: string): ParsedEnvExample {
  const lines = text.split(/\r?\n/);
  const settings: EnvExampleSetting[] = [];
  let nonBlank = -1;
  lines.forEach((line, lineIndex) => {
    if (line.trim() === '') return;
    nonBlank += 1;
    const m = ASSIGNMENT.exec(line.trim());
    if (!m) return;
    settings.push({
      name: m[2] ?? '',
      value: (m[3] ?? '').trim(),
      commented: m[1] !== undefined,
      lineIndex,
      nonBlankIndex: nonBlank,
    });
  });
  return { lines, settings };
}

export function isCommentLine(line: string): boolean {
  return line.trim().startsWith('#');
}

/**
 * Contiguous comment lines (text without the leading `#`) directly above
 * `lineIndex`, in file order. Stops at a blank line or a non-comment line.
 */
export function commentLinesAbove(parsed: ParsedEnvExample, lineIndex: number): string[] {
  const out: string[] = [];
  for (let i = lineIndex - 1; i >= 0; i--) {
    const line = parsed.lines[i] ?? '';
    if (!isCommentLine(line)) break;
    out.unshift(line.trim().replace(/^#\s?/, ''));
  }
  return out;
}

/**
 * The purpose comment block of a setting: the comment lines directly above it,
 * or, when it directly follows other settings that share one comment (a group),
 * the comment block above that group.
 */
export function purposeComment(parsed: ParsedEnvExample, setting: EnvExampleSetting): string[] {
  let i = setting.lineIndex;
  for (;;) {
    const above = commentLinesAbove(parsed, i);
    if (above.length > 0) return above;
    const prev = i - 1;
    const prevLine = parsed.lines[prev] ?? '';
    if (prev >= 0 && ASSIGNMENT.test(prevLine.trim()) && !isCommentLine(prevLine)) {
      i = prev;
      continue;
    }
    return [];
  }
}

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export function readEnvExampleText(): string {
  return readFileSync(resolve(REPO_ROOT, '.env.example'), 'utf8');
}
