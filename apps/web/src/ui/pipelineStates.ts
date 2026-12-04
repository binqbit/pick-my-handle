import type { PipelineNodeView } from '@pmh/core';
import type { SigilId } from './icons';

export type PipelineStatus = PipelineNodeView['status'];

/** Frame treatment. Each status has its own, so status never relies on colour alone. */
export type PipelineFrame =
  'dim' | 'portal' | 'filament' | 'wisp' | 'beacon' | 'warning' | 'lit' | 'dashed' | 'cracked';

/**
 * Motion per status (design table). `*-once` plays a single time when the node
 * enters the status; `spin`, `orbit` and `pulse` loop and are the only infinite
 * animations. All of them stop under reduced motion.
 */
export type PipelineMotion =
  'none' | 'ring-once' | 'spin' | 'orbit' | 'pulse' | 'glow-once' | 'shake-once';

export interface PipelineStateConfig {
  /** Visible text label. The status is always conveyed by this text. */
  label: string;
  /** Status sigil, rendered `aria-hidden` next to the label. */
  icon: SigilId;
  frame: PipelineFrame;
  motion: PipelineMotion;
  /** True for live indicators (working, waitingForAgent, needsHuman) only. */
  loop: boolean;
  /**
   * Shows the per-card Stop / Continue control. Matches the existing
   * LaunchPage rule: every status except done, failed, queued and needsConfig.
   */
  pausable: boolean;
}

/** All 9 statuses, in pipeline lifecycle order. */
export const PIPELINE_STATUSES: readonly PipelineStatus[] = [
  'queued',
  'opening',
  'working',
  'waitingForAgent',
  'needsHuman',
  'needsConfig',
  'done',
  'unverified',
  'failed',
];

/**
 * Per-status identity for `PipelineNode`. A node renders only its own entry,
 * so no label, icon, or frame of another status can leak in. Labels keep the
 * wording of the previous `.pmh-pipe-badge` text.
 */
export const PIPELINE_STATES: Readonly<Record<PipelineStatus, Readonly<PipelineStateConfig>>> = {
  queued: {
    label: 'Queued',
    icon: 'plan',
    frame: 'dim',
    motion: 'none',
    loop: false,
    pausable: false,
  },
  opening: {
    label: 'Opening',
    icon: 'key',
    frame: 'portal',
    motion: 'ring-once',
    loop: false,
    pausable: true,
  },
  working: {
    label: 'Working',
    icon: 'register',
    frame: 'filament',
    motion: 'spin',
    loop: true,
    pausable: true,
  },
  waitingForAgent: {
    label: 'Waiting on agent',
    icon: 'agent',
    frame: 'wisp',
    motion: 'orbit',
    loop: true,
    pausable: true,
  },
  needsHuman: {
    label: 'Needs you',
    icon: 'seal',
    frame: 'beacon',
    motion: 'pulse',
    loop: true,
    pausable: true,
  },
  needsConfig: {
    label: 'Needs setup',
    icon: 'warn',
    frame: 'warning',
    motion: 'none',
    loop: false,
    pausable: false,
  },
  done: {
    label: 'Done',
    icon: 'lantern',
    frame: 'lit',
    motion: 'glow-once',
    loop: false,
    pausable: false,
  },
  unverified: {
    label: 'Unverified',
    icon: 'search',
    frame: 'dashed',
    motion: 'none',
    loop: false,
    pausable: true,
  },
  failed: {
    label: 'Failed',
    icon: 'skull',
    frame: 'cracked',
    motion: 'shake-once',
    loop: false,
    pausable: false,
  },
};

/** Instructions linked to every grip via `aria-describedby`. */
export const REORDER_INSTRUCTIONS =
  'Space to pick up, arrows to move, Space to drop, Escape to cancel';
