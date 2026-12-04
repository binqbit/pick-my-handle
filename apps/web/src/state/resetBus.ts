/**
 * Tiny pub/sub so `LaunchContext.reset()` can clear the Brand, Security and
 * account-status stores without those providers depending on LaunchContext.
 */
type Listener = () => void;

const listeners = new Set<Listener>();

/** Subscribe to full-state resets; returns an unsubscribe fn. */
export function onStateReset(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** localStorage keys owned by the stores that reset together with the launch. */
export const BRAND_STORAGE_KEY = 'pmh.brand.v1';
export const SECURITY_STORAGE_KEY = 'pmh.security.v1';
export const ACCOUNT_STATUS_STORAGE_KEY = 'pmh.accountStatus.v1';

/** Remove the persisted stores and tell mounted providers to drop their memory state. */
export function resetPersistedState(): void {
  for (const key of [BRAND_STORAGE_KEY, SECURITY_STORAGE_KEY, ACCOUNT_STATUS_STORAGE_KEY]) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* storage may be unavailable; non-fatal */
    }
  }
  for (const fn of [...listeners]) fn();
}
