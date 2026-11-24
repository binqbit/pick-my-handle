import type { AvailabilityResult, Handle, ServiceDescriptor } from '@pmh/core';

/**
 * Email availability.
 *
 * There is NO reliable public way to check whether a Gmail (or most provider)
 * address is free: Google blocks programmatic checks, and SMTP probing is
 * unreliable (it answers "yes" to everything). The only dependable check is the
 * provider's own signup form. So email targets resolve HONESTLY to `unverified`
 * with a "manual" reason here, and are confirmed later via a browser handoff on
 * the provider's signup page — never guessed.
 */
export const EMAIL_PROVIDERS = [
  { id: 'gmail', displayName: 'Gmail', domain: 'gmail.com' },
] as const;

export function emailDescriptor(providerId: string, displayName: string): ServiceDescriptor {
  return {
    id: `email:${providerId}`,
    displayName: `${displayName} email`,
    tier: 'optional',
    capability: 'browser',
    mode: 'live',
    category: 'professional',
    checkMethod: 'manual',
  };
}

export function checkEmail(handle: Handle, providerId: string, displayName: string): AvailabilityResult {
  return {
    service: `email:${providerId}`,
    name: handle,
    state: 'unverified',
    reason: 'no public check — confirm on the provider signup form (manual)',
    source: { kind: 'platform', via: 'browser' },
    checkedAt: Date.now(),
  };
}
