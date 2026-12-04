/**
 * The stage model: the seven launch stages, their routes, and their theme hue.
 *
 * `hue` drives `--stage-hue` through the `data-stage` attribute on the app root.
 * `index` is the stage's position in the journey and is used to derive
 * page-transition direction.
 */

export type StageId = 'search' | 'plan' | 'prepare' | 'launch' | 'brand' | 'security' | 'registry';

/**
 * Sigil names used by the stages. These match the stage icons in the sigil set
 * (`ui/icons`), which defines the full `SigilId` union.
 */
export type StageSigil =
  'search' | 'plan' | 'prepare' | 'register' | 'brand' | 'security' | 'registry';

export interface StageDef {
  id: StageId;
  /** Existing route. */
  to: string;
  label: string;
  sigil: StageSigil;
  /** Ritual name shown in the stage eyebrow, e.g. "Summon". */
  ritual: string;
  /** Hue in degrees, in [0, 360). */
  hue: number;
  index: number;
  /** When true the route matches only exactly (used for `/`). */
  end?: boolean;
}

/** The brand-launch journey, in order. */
export const STAGES: readonly StageDef[] = [
  {
    id: 'search',
    to: '/',
    label: 'Search',
    sigil: 'search',
    ritual: 'Summon',
    hue: 28,
    index: 0,
    end: true,
  },
  {
    id: 'plan',
    to: '/plan',
    label: 'Plan',
    sigil: 'plan',
    ritual: 'Draw the circle',
    hue: 42,
    index: 1,
  },
  {
    id: 'prepare',
    to: '/prepare',
    label: 'Prepare',
    sigil: 'prepare',
    ritual: 'Gather ingredients',
    hue: 160,
    index: 2,
  },
  {
    id: 'launch',
    to: '/launch',
    label: 'Register',
    sigil: 'register',
    ritual: 'Cast the spells',
    hue: 275,
    index: 3,
  },
  {
    id: 'brand',
    to: '/brand',
    label: 'Brand',
    sigil: 'brand',
    ritual: 'Dress the vessel',
    hue: 320,
    index: 4,
  },
  {
    id: 'security',
    to: '/security',
    label: 'Security',
    sigil: 'security',
    ritual: 'Ward the house',
    hue: 205,
    index: 5,
  },
  {
    id: 'registry',
    to: '/registry',
    label: 'Registry',
    sigil: 'registry',
    ritual: 'The grimoire',
    hue: 38,
    index: 6,
  },
];

/** The default stage, used for unknown routes. */
export const DEFAULT_STAGE: StageDef = STAGES[0]!;

/** True when `pathname` belongs to `stage`'s route (exact for `end`, else whole-segment prefix). */
export function matchesStage(stage: StageDef, pathname: string): boolean {
  if (stage.end) return pathname === stage.to;
  return pathname === stage.to || pathname.startsWith(`${stage.to}/`);
}

/** Returns the stage for a route, or the `search` stage if no stage matches. */
export function stageFromPath(pathname: string): StageDef {
  return STAGES.find((s) => matchesStage(s, pathname)) ?? DEFAULT_STAGE;
}
