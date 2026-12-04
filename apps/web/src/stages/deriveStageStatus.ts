/**
 * Journey stage status, derived purely from existing state.
 *
 * No new persisted state: the inputs are the launch state already held in
 * `LaunchContext` and the pipeline nodes cached from the agent's `pipeline` /
 * `pipelineNode` events. Identical inputs always produce identical output.
 */
import type {
  AvailabilityResult,
  LaunchPlan,
  PipelineNodeView,
  PreparationConfig,
} from '@pmh/core';
import { STAGES } from './stages.js';
import type { StageId } from './stages.js';

export type StageStatus = 'locked' | 'available' | 'current' | 'complete';

/**
 * The slice of launch state the derivation reads. `LaunchContext`'s value is
 * structurally assignable to it, so callers pass `useLaunch()` directly.
 */
export interface StageStatusLaunch {
  results: Record<string, AvailabilityResult>;
  plan: LaunchPlan | null;
  preparation: PreparationConfig | null;
}

interface Progress {
  searchDone: boolean;
  planDone: boolean;
  prepDone: boolean;
  registerDone: boolean;
  registerRan: boolean;
}

function progress(launch: StageStatusLaunch, nodes: readonly PipelineNodeView[]): Progress {
  const registerRan = nodes.length > 0;
  return {
    searchDone: Object.keys(launch.results).length > 0,
    planDone: launch.plan !== null && launch.plan.confirmed,
    prepDone: launch.preparation !== null,
    registerDone: registerRan && nodes.every((n) => n.status === 'done'),
    registerRan,
  };
}

function doneMap(p: Progress): Record<StageId, boolean> {
  return {
    search: p.searchDone,
    plan: p.planDone,
    prepare: p.prepDone,
    launch: p.registerDone,
    brand: false,
    security: false,
    registry: false,
  };
}

function reachableMap(p: Progress): Record<StageId, boolean> {
  return {
    search: true,
    plan: p.searchDone,
    prepare: p.planDone,
    launch: p.planDone && p.prepDone,
    brand: p.registerRan,
    security: p.registerRan,
    registry: p.registerRan,
  };
}

/**
 * Status of every stage, in priority order: `current` for the stage at
 * `currentIndex`, `complete` when its completion condition holds, `available`
 * when its prerequisite holds, otherwise `locked`. An index outside `[0, 6]`
 * (e.g. `-1` for an unknown route) yields no `current` stage.
 */
export function deriveStageStatus(
  launch: StageStatusLaunch,
  pipelineNodes: readonly PipelineNodeView[],
  currentIndex: number,
): Record<StageId, StageStatus> {
  const p = progress(launch, pipelineNodes);
  const done = doneMap(p);
  const reachable = reachableMap(p);
  const status = {} as Record<StageId, StageStatus>;
  for (const stage of STAGES) {
    if (stage.index === currentIndex) status[stage.id] = 'current';
    else if (done[stage.id]) status[stage.id] = 'complete';
    else if (reachable[stage.id]) status[stage.id] = 'available';
    else status[stage.id] = 'locked';
  }
  return status;
}

/**
 * The message naming the missing prerequisite for `stageId`, or `null` when
 * its prerequisite is met (the stage is reachable). Shown when the user
 * activates a locked stage; navigation still happens.
 */
export function unmetPrerequisite(
  stageId: StageId,
  launch: StageStatusLaunch,
  nodes: readonly PipelineNodeView[],
): string | null {
  const p = progress(launch, nodes);
  if (reachableMap(p)[stageId]) return null;
  switch (stageId) {
    case 'search':
      return null;
    case 'plan':
      return 'Search for a handle first.';
    case 'prepare':
      return 'Confirm your plan first.';
    case 'launch':
      return p.planDone
        ? 'Finish preparation first.'
        : 'Confirm your plan and finish preparation first.';
    case 'brand':
    case 'security':
    case 'registry':
      return 'Start registration first.';
  }
}
