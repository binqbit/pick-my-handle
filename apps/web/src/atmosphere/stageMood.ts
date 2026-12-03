/**
 * Stage mood: maps the current stage plus app status to atmosphere engine parameters.
 *
 * Pure and deterministic. The engine cross-fades between moods; this module only
 * decides the target values.
 */

import type { AgentStatus } from '../agent/AgentProvider';
import { STAGES, type StageDef, type StageId } from '../stages/stages';

export interface Mood {
  /** Hue in degrees, in [0, 360). Taken from the stage. */
  hue: number;
  /** Ember particles spawned per second. */
  emberRate: number;
  /** Horizontal drift applied to particles and fog (arbitrary engine units, >= 0). */
  windSpeed: number;
  /** Fog layer opacity, in [0, 1]. */
  fogOpacity: number;
  /** Bat crossings per minute. */
  flashChance: number;
  /** Colour saturation multiplier, in [0, 1]. 1 is full colour. */
  saturation: number;
  /** When true the fog opacity pulses slowly (agent is connecting). */
  fogPulse: boolean;
}

type StageCharacter = Pick<Mood, 'emberRate' | 'windSpeed' | 'fogOpacity' | 'flashChance'>;

/** Per-stage character at `online` status with no active pipeline. */
const STAGE_CHARACTER: Record<StageId, StageCharacter> = {
  // Warm candlelight: steady embers, light breeze.
  search: { emberRate: 6, windSpeed: 0.6, fogOpacity: 0.45, flashChance: 1 },
  // Aged scroll: calm, few embers, still air.
  plan: { emberRate: 3, windSpeed: 0.3, fogOpacity: 0.35, flashChance: 0.5 },
  // Alchemy: thick green mist with a slow drift.
  prepare: { emberRate: 4, windSpeed: 0.2, fogOpacity: 0.6, flashChance: 0.75 },
  // Arcane energy: the busiest stage, more embers and more wind.
  launch: { emberRate: 10, windSpeed: 1.2, fogOpacity: 0.5, flashChance: 1.5 },
  // Magenta glow: lively but lighter mist.
  brand: { emberRate: 7, windSpeed: 0.8, fogOpacity: 0.4, flashChance: 1 },
  // Ward / frost: cold, sparse embers, brisk wind, heavy fog.
  security: { emberRate: 2, windSpeed: 0.9, fogOpacity: 0.65, flashChance: 0.5 },
  // Vault / grimoire: calm gold, still air.
  registry: { emberRate: 3, windSpeed: 0.25, fogOpacity: 0.35, flashChance: 0.5 },
};

/** Ember multiplier while a pipeline node is active (the séance is underway). */
export const PIPELINE_EMBER_BOOST = 1.3;

/** Offline: the house is quiet. */
const OFFLINE_EMBER_FACTOR = 0.4;
const OFFLINE_WIND_FACTOR = 0.5;
const OFFLINE_FOG_FACTOR = 0.7;
const OFFLINE_FLASH_FACTOR = 0.5;
export const OFFLINE_SATURATION = 0.35;

/** Normalises any number to a hue in [0, 360). Non-finite input becomes 0. */
export function clampHue(hue: number): number {
  if (!Number.isFinite(hue)) return 0;
  const h = ((hue % 360) + 360) % 360;
  // Guards against `-0` and float rounding that lands on exactly 360.
  return h >= 360 || Object.is(h, -0) ? 0 : h;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function resolveStage(stage: StageDef | StageId): StageDef {
  if (typeof stage !== 'string') return stage;
  return STAGES.find((s) => s.id === stage) ?? STAGES[0]!;
}

export function moodFor(
  stage: StageDef | StageId,
  agentStatus: AgentStatus,
  pipelineActive: boolean,
): Mood {
  const def = resolveStage(stage);
  const base = STAGE_CHARACTER[def.id] ?? STAGE_CHARACTER.search;

  let { emberRate, windSpeed, fogOpacity, flashChance } = base;
  let saturation = 1;

  if (agentStatus === 'offline') {
    emberRate *= OFFLINE_EMBER_FACTOR;
    windSpeed *= OFFLINE_WIND_FACTOR;
    fogOpacity *= OFFLINE_FOG_FACTOR;
    flashChance *= OFFLINE_FLASH_FACTOR;
    saturation = OFFLINE_SATURATION;
  }

  if (pipelineActive) emberRate *= PIPELINE_EMBER_BOOST;

  return {
    hue: clampHue(def.hue),
    emberRate: Math.max(0, emberRate),
    windSpeed: Math.max(0, windSpeed),
    fogOpacity: clamp01(fogOpacity),
    flashChance: Math.max(0, flashChance),
    saturation: clamp01(saturation),
    fogPulse: agentStatus === 'connecting',
  };
}
