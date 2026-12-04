/**
 * Authenticated-state probe (Requirements 3.7–3.10).
 *
 * Read-only: inspects the DOM for logged-in markers and never writes anything
 * (no `addCookies`, no registry upsert, no profile changes). The caller logs
 * the outcome to the Diagnostic_Record log.
 */

/** DOM markers that indicate a signed-in session (shared with `reconcileNode`). */
export const AUTH_SELECTORS: readonly string[] = Object.freeze([
  "a[href*='logout' i]",
  "a[href*='signout' i]",
  "[data-testid*='profile' i]",
]);

/** Default verification budget after Reconnect/Restore (Requirements 3.7, 3.8). */
export const AUTH_PROBE_TIMEOUT_MS = 10_000;

export type AuthProbeOutcome = 'preserved' | 'lost' | 'timeout';

export interface AuthProbeResult {
  outcome: AuthProbeOutcome;
  /** ISO 8601 UTC time the probe finished. */
  checkedAt: string;
}

/** Answers "is this selector present right now?". */
export type HasSelector = (selector: string) => Promise<boolean>;

/** Minimal Playwright `Page` surface the probe needs. */
export interface LocatorPage {
  locator(selector: string): { count(): Promise<number> };
}

/** Anything with a `hasSelector` method (e.g. `BrowserSandbox`). */
export interface SelectorSource {
  hasSelector: HasSelector;
}

export type AuthProbeTarget = LocatorPage | SelectorSource | HasSelector;

function toHasSelector(target: AuthProbeTarget): HasSelector {
  if (typeof target === 'function') return target;
  if ('hasSelector' in target && typeof target.hasSelector === 'function') {
    return (s) => target.hasSelector(s);
  }
  const page = target as LocatorPage;
  return async (s) => (await page.locator(s).count()) > 0;
}

/**
 * Shared heuristic: true when any of `AUTH_SELECTORS` is present. Checks in
 * order and stops at the first hit. A throwing check counts as "absent".
 */
export async function hasAuthMarker(target: AuthProbeTarget): Promise<boolean> {
  const has = toHasSelector(target);
  for (const selector of AUTH_SELECTORS) {
    let present = false;
    try {
      present = await has(selector);
    } catch {
      present = false;
    }
    if (present) return true;
  }
  return false;
}

/**
 * Verify the authenticated state within `timeoutMs`.
 * - `preserved`: a marker was found before the deadline;
 * - `lost`: all checks finished before the deadline and none matched;
 * - `timeout`: the checks did not finish in time (never treated as preserved).
 */
export async function probeAuthenticated(
  page: AuthProbeTarget,
  opts: { timeoutMs: number } = { timeoutMs: AUTH_PROBE_TIMEOUT_MS },
): Promise<AuthProbeResult> {
  const timeoutMs = Number.isFinite(opts.timeoutMs)
    ? Math.max(0, opts.timeoutMs)
    : AUTH_PROBE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const check = hasAuthMarker(page).then(
    (found): AuthProbeOutcome => (found ? 'preserved' : 'lost'),
    (): AuthProbeOutcome => 'lost',
  );
  try {
    const outcome = await Promise.race([check, timedOut]);
    return { outcome, checkedAt: new Date().toISOString() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
