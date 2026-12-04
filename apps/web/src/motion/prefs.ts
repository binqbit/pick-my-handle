/**
 * UI preferences persisted in `localStorage` under `pmh.ui.v1`.
 *
 * Only the user's choices are stored (motion override and FX quality), never
 * the adaptive atmosphere tier, secrets, or launch data.
 */

export type MotionOverride = 'system' | 'reduce' | 'full';
export type FxQuality = 'high' | 'medium' | 'low' | 'off';

export interface UiPrefs {
  userOverride: MotionOverride;
  fxQuality: FxQuality;
}

export const UI_PREFS_KEY = 'pmh.ui.v1';

export const MOTION_OVERRIDES: readonly MotionOverride[] = ['system', 'reduce', 'full'];
/** Ordered from richest to none. */
export const FX_QUALITIES: readonly FxQuality[] = ['high', 'medium', 'low', 'off'];

export const DEFAULT_PREFS: Readonly<UiPrefs> = Object.freeze({
  userOverride: 'system',
  fxQuality: 'high',
});

export function isMotionOverride(value: unknown): value is MotionOverride {
  return typeof value === 'string' && (MOTION_OVERRIDES as readonly string[]).includes(value);
}

export function isFxQuality(value: unknown): value is FxQuality {
  return typeof value === 'string' && (FX_QUALITIES as readonly string[]).includes(value);
}

/**
 * Parses stored prefs. Never throws: missing, malformed, or wrongly shaped
 * input yields the defaults; each valid field is kept on its own.
 */
export function parsePrefs(raw: string | null): UiPrefs {
  if (raw === null) return { ...DEFAULT_PREFS };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_PREFS };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ...DEFAULT_PREFS };
  const rec = data as Record<string, unknown>;
  return {
    userOverride: isMotionOverride(rec.userOverride)
      ? rec.userOverride
      : DEFAULT_PREFS.userOverride,
    fxQuality: isFxQuality(rec.fxQuality) ? rec.fxQuality : DEFAULT_PREFS.fxQuality,
  };
}

export function serializePrefs(prefs: UiPrefs): string {
  return JSON.stringify({ userOverride: prefs.userOverride, fxQuality: prefs.fxQuality });
}

type PrefsStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): PrefsStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // Accessing localStorage can throw (e.g. blocked storage).
    return null;
  }
}

/** Reads prefs; storage errors fall back to defaults. */
export function loadPrefs(storage: PrefsStorage | null = defaultStorage()): UiPrefs {
  if (!storage) return { ...DEFAULT_PREFS };
  try {
    return parsePrefs(storage.getItem(UI_PREFS_KEY));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Writes prefs; returns false when storage is unavailable or full. */
export function savePrefs(
  prefs: UiPrefs,
  storage: PrefsStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(UI_PREFS_KEY, serializePrefs(prefs));
    return true;
  } catch {
    return false;
  }
}

/**
 * The FX quality actually used. Under reduced motion it is capped at `low`
 * (`off` stays `off`). Pure: the stored value is never modified.
 */
export function effectiveFxQuality(stored: FxQuality, reduced: boolean): FxQuality {
  if (!reduced) return stored;
  return FX_QUALITIES.indexOf(stored) < FX_QUALITIES.indexOf('low') ? 'low' : stored;
}
