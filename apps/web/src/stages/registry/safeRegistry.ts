import type { StatusValue } from '@pmh/core';

export interface RegistryStatuses {
  registration: StatusValue;
  brandSetup: StatusValue;
  securitySetup: StatusValue;
}

export interface SafeRegistryRow {
  service: string;
  label: string;
  login: string;
  hasPassword: boolean;
  statuses: RegistryStatuses;
}

export interface SafeRegistry {
  brand: string;
  exportedAt: string;
  accounts: Array<{
    service: string;
    name: string;
    login: string;
    passwordRef: string | null;
    statuses: RegistryStatuses;
  }>;
}

/**
 * Builds the safe registry export. It never contains a password: only a
 * password-manager reference (`pm://...`) when the account has one.
 */
export function buildSafeRegistry(
  handle: string,
  rows: SafeRegistryRow[],
  now: Date,
): SafeRegistry {
  return {
    brand: handle,
    exportedAt: now.toISOString(),
    accounts: rows.map((r) => ({
      service: r.service,
      name: r.label,
      login: r.login,
      passwordRef: r.hasPassword ? `pm://pick-my-handle/${r.service}` : null,
      statuses: { ...r.statuses },
    })),
  };
}
