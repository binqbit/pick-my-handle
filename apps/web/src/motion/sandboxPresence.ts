/**
 * Tracks whether a live `SandboxView` is mounted. Page transitions read this
 * so they never start a view transition over a live screencast.
 *
 * A plain counter, not React state: registering never re-renders anything.
 */

let mounted = 0;

/**
 * Registers one mounted sandbox and returns its release function. Releasing
 * more than once has no effect, so it is safe as a React effect cleanup.
 */
export function registerSandbox(): () => void {
  mounted += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    mounted -= 1;
  };
}

/** True while at least one `SandboxView` is mounted. */
export function isSandboxMounted(): boolean {
  return mounted > 0;
}
