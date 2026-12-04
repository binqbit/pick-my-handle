import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProfileMeta, WorkspaceId } from './types.js';

export const PROFILE_META_FILE = '.pmh-session-meta.json';

export function profileMetaPath(profileDir: string): string {
  return join(profileDir, PROFILE_META_FILE);
}

/** True when `s` is a string that parses to a valid date. */
function validTime(s: unknown): s is string {
  return typeof s === 'string' && !Number.isNaN(Date.parse(s));
}

/**
 * Read `<profileDir>/.pmh-session-meta.json`. Returns null when the file is
 * missing, unreadable, or malformed (the caller treats that as "no timestamp").
 */
export function readProfileMeta(profileDir: string): ProfileMeta | null {
  try {
    const p = profileMetaPath(profileDir);
    if (!existsSync(p)) return null;
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<ProfileMeta> | null;
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.workspaceId !== 'string' || !validTime(raw.lastSessionUpdateAt)) return null;
    return { workspaceId: raw.workspaceId, lastSessionUpdateAt: raw.lastSessionUpdateAt };
  } catch {
    return null;
  }
}

/** Write the meta file atomically (temp file + rename). Returns false on failure. */
export function writeProfileMeta(
  profileDir: string,
  workspaceId: WorkspaceId,
  at: Date = new Date(),
): boolean {
  try {
    mkdirSync(profileDir, { recursive: true });
    const meta: ProfileMeta = { workspaceId, lastSessionUpdateAt: at.toISOString() };
    const p = profileMetaPath(profileDir);
    const tmp = `${p}.tmp`;
    writeFileSync(tmp, JSON.stringify(meta), 'utf8');
    renameSync(tmp, p);
    return true;
  } catch {
    return false;
  }
}

export type RestoreReason =
  | 'forced'
  | 'snapshot-newer'
  | 'profile-has-no-timestamp'
  | 'snapshot-legacy-no-timestamp'
  | 'profile-newer'
  | 'snapshot-unreadable';

export interface RestoreDecision {
  restore: boolean;
  reason: RestoreReason;
}

export interface RestoreInput {
  /** lastSessionUpdateAt of the profile, or null/undefined when unknown. */
  profileUpdatedAt?: string | null;
  /** capturedAt of the snapshot. */
  snapshotCapturedAt?: string | null;
  forceRestore?: boolean;
  /** False when the snapshot could not be read/parsed. */
  snapshotValid?: boolean;
}

/**
 * Pure restore/skip decision for a saved storageState.
 * - unreadable snapshot (snapshotValid=false): skip (profile unchanged), even when forced;
 * - forceRestore: restore;
 * - legacy snapshot (capturedAt missing or not a valid date, saved before
 *   timestamps existed): it is older than any timestamped profile, so skip with
 *   'profile-newer' when the profile has a timestamp; otherwise restore with
 *   'snapshot-legacy-no-timestamp' (the caller applies the "only fill an empty
 *   profile" rule for this reason);
 * - profile without a timestamp: restore (same "only fill an empty profile" rule);
 * - skip iff the profile timestamp is strictly newer than the snapshot's;
 * - otherwise restore.
 */
export function decideRestore(input: RestoreInput): RestoreDecision {
  if (input.snapshotValid === false) return { restore: false, reason: 'snapshot-unreadable' };
  if (input.forceRestore) return { restore: true, reason: 'forced' };
  const captured = input.snapshotCapturedAt;
  const profileAt = input.profileUpdatedAt;
  if (!validTime(captured)) {
    return validTime(profileAt)
      ? { restore: false, reason: 'profile-newer' }
      : { restore: true, reason: 'snapshot-legacy-no-timestamp' };
  }
  if (!validTime(profileAt)) return { restore: true, reason: 'profile-has-no-timestamp' };
  if (Date.parse(profileAt) > Date.parse(captured)) {
    return { restore: false, reason: 'profile-newer' };
  }
  return { restore: true, reason: 'snapshot-newer' };
}
