/**
 * The sigil set: path data for every icon, drawn on a 24×24 grid for a
 * 1.5px stroke with round caps and joins.
 *
 * Every shape is an open or closed stroked `path` (no fills), so any icon can be
 * "drawn on" by animating `stroke-dashoffset`. The `Icon` wrapper sets
 * `pathLength="1"` on each path, so a draw-on only needs
 * `stroke-dasharray: 1; stroke-dashoffset: 1 → 0`, whatever the path's real length.
 *
 * Paths are listed in drawing order (outline first, details after), so a
 * staggered draw-on reads naturally.
 */

import type { StageId } from '../../stages/stages';

export const SIGIL_IDS = [
  'search',
  'plan',
  'prepare',
  'register',
  'brand',
  'security',
  'registry',
  'agent',
  'lock',
  'key',
  'check',
  'warn',
  'lantern',
  'skull',
  'cauldron',
  'seal',
] as const;

export type SigilId = (typeof SIGIL_IDS)[number];

/** A circle as a closed path, so circles animate like every other stroke. */
function ring(cx: number, cy: number, r: number): string {
  return `M${cx + r} ${cy}a${r} ${r} 0 1 1-${2 * r} 0a${r} ${r} 0 1 1 ${2 * r} 0Z`;
}

export const SIGIL_PATHS: Readonly<Record<SigilId, readonly string[]>> = {
  // Eye: almond with pointed corners, iris, slit pupil, three lashes.
  search: [
    'M2.5 12C5.5 7 8.5 5 12 5s6.5 2 9.5 7c-3 5-6 7-9.5 7s-6.5-2-9.5-7Z',
    ring(12, 12, 3.5),
    'M12 10.5v3',
    'M12 2v1.5',
    'M6.5 3.5l.8 1.3',
    'M17.5 3.5l-.8 1.3',
  ],
  // Scroll: two rolls joined by a sheet with lines of text.
  plan: [
    'M5 3.5h14a1.5 1.5 0 0 1 0 3H5a1.5 1.5 0 0 1 0-3Z',
    'M6.5 6.5v11',
    'M17.5 6.5v11',
    'M5 17.5h14a1.5 1.5 0 0 1 0 3H5a1.5 1.5 0 0 1 0-3Z',
    'M9.5 10h5',
    'M9.5 13.5h3',
  ],
  // Round-bottom flask with a liquid line and bubbles.
  prepare: [
    'M10.5 3v5.3A6.5 6.5 0 1 0 13.5 8.3V3',
    'M9 3h6',
    'M5.8 14.5c2-1 4 1 6.2 0s4.2-1 6.2 0',
    'M10 17.5h.01',
    'M13.5 18.5h.01',
  ],
  // Wand with a four-point spark at its tip.
  register: [
    'M4.5 19.5l10-10',
    'M12.5 8.5l3 3',
    'M18 2.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9Z',
    'M7 4.5v2M6 5.5h2',
    'M19.5 14.5v2M18.5 15.5h2',
  ],
  // Oval hand mirror with a glint and a cross-guard handle.
  brand: [
    'M17.5 9a5.5 6.5 0 1 1-11 0a5.5 6.5 0 1 1 11 0Z',
    'M9.5 7a3 3 0 0 1 2-2',
    'M12 15.5v6',
    'M10 18.5h4',
  ],
  // Shield bearing the Algiz protection rune.
  security: [
    'M12 2.5l7.5 3v5.5c0 4.6-3.2 8.6-7.5 10.5c-4.3-1.9-7.5-5.9-7.5-10.5V5.5Z',
    'M12 8v8',
    'M9 9.5l3 3 3-3',
  ],
  // Grimoire: bound book with a diamond emblem.
  registry: [
    'M5 19.5v-15A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5Z',
    'M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3',
    'M12 7l2.5 3.5L12 14l-2.5-3.5Z',
  ],
  // Wisp: a leaning flame-spirit with two eyes.
  agent: [
    'M12 21a5.5 5.5 0 0 1-5.5-5.5C6.5 11 12 9 12 3c0 0 5.5 4 5.5 12.5A5.5 5.5 0 0 1 12 21Z',
    'M10 15.5h.01',
    'M14 15.5h.01',
  ],
  // Padlock with a pointed-arch shackle and a keyhole.
  lock: [
    'M8 11V7.5C8 5 10 3 12 2.5c2 .5 4 2.5 4 5V11',
    'M6.5 11h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z',
    ring(12, 15, 1),
    'M12 16v2',
  ],
  // Skeleton key: cross-marked bow, shaft, two bits.
  key: [ring(6, 12, 3.5), 'M6 10.5v3M4.5 12h3', 'M9.5 12H21', 'M17 12v3', 'M20 12v2.5'],
  check: ['M4.5 12.5l5 5 10-11'],
  // Warning triangle with an exclamation mark.
  warn: ['M12 3.5l9.5 16.5h-19Z', 'M12 9.5v5', 'M12 17.5h.01'],
  // Jack-o'-lantern: stem, body, carved eyes, jagged grin.
  lantern: [
    'M12 7V4.5c0-.8.7-1.5 1.5-1.5',
    'M12 7c-5 0-8.5 2.8-8.5 6.8s3.5 6.7 8.5 6.7 8.5-2.7 8.5-6.7S17 7 12 7Z',
    'M8 12l1.5-1.5L11 12Z',
    'M13 12l1.5-1.5L16 12Z',
    'M8 15.5l1.3 1 1.3-1 1.4 1 1.4-1 1.3 1 1.3-1',
  ],
  // Skull: cranium and jaw, eye sockets, nose, teeth.
  skull: [
    'M12 3a7.5 7.5 0 0 0-7.5 7.5c0 2.5 1.2 4.6 3 5.9V19a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-2.6c1.8-1.3 3-3.4 3-5.9A7.5 7.5 0 0 0 12 3Z',
    ring(9, 11, 1.6),
    ring(15, 11, 1.6),
    'M12 13.5l-1 2h2Z',
    'M10.5 20v-2M13.5 20v-2',
  ],
  // Cauldron: rim, pot, legs, rising bubbles.
  cauldron: [
    'M3.5 9h17',
    'M5 9c-.5 5 1.5 9.5 7 9.5s7.5-4.5 7-9.5',
    'M7.5 17.5l-1 3',
    'M16.5 17.5l1 3',
    ring(9.5, 5.5, 1.5),
    ring(14, 3.5, 1),
    'M15.5 6.5h.01',
  ],
  // Wax seal: outer disc, inner ring, pentagram imprint.
  seal: [ring(12, 12, 8.5), ring(12, 12, 5.5), 'M12 8l2.35 7.24-6.15-4.48h7.6l-6.15 4.48Z'],
};

/** The sigil for each stage. `launch` is shown as `register` (the user-facing stage name). */
const STAGE_SIGILS: Readonly<Record<StageId, SigilId>> = {
  search: 'search',
  plan: 'plan',
  prepare: 'prepare',
  launch: 'register',
  brand: 'brand',
  security: 'security',
  registry: 'registry',
};

export function sigilFor(stageId: StageId): SigilId {
  return STAGE_SIGILS[stageId];
}
