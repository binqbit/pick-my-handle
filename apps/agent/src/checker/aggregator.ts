import {
  resolveAvailability,
  type AvailabilityResult,
  type Handle,
  type ServiceDescriptor,
} from '@pmh/core';
import { HttpCheckProvider } from './httpProvider.js';
import { checkDomain, domainDescriptor } from './domainChecker.js';
import { checkEmail, emailDescriptor, EMAIL_PROVIDERS } from './emailChecker.js';

export interface CheckRunOptions {
  /** Max concurrent probes. */
  concurrency: number;
  /** Per-request timeout. */
  timeoutMs: number;
  /** Minimum delay between successive probe starts (rate-limit politeness). */
  minDelayMs: number;
  /** TLDs to check as domains (RDAP). Empty => no domain checks. */
  domains?: string[];
  /** Include email-provider targets (resolved manual/unverified). */
  email?: boolean;
}

export const DEFAULT_RUN_OPTIONS: CheckRunOptions = {
  concurrency: 6,
  timeoutMs: 8000,
  minDelayMs: 120,
};

/** The stored availability report for one username across the catalog. */
export interface AvailabilityReport {
  name: Handle;
  startedAt: number;
  finishedAt: number;
  results: AvailabilityResult[];
  summary: {
    available: number;
    taken: number;
    invalid: number;
    unverified: number;
    skippedAuthRequired: number;
    skippedManual: number;
  };
}

/**
 * Resolve a single service's availability. Services that cannot be checked
 * publicly in this release are resolved HONESTLY to `unverified` with a reason
 * (never guessed). Auth-required checking is planned for the next release.
 */
async function resolveOne(
  name: Handle,
  svc: ServiceDescriptor,
  opts: CheckRunOptions,
): Promise<AvailabilityResult> {
  const method = svc.checkMethod ?? 'manual';

  if (method === 'auth-required') {
    return mkUnverified(svc, name, 'requires authentication (planned for next release)');
  }
  if (method === 'manual' || !svc.checkProbe) {
    return mkUnverified(svc, name, 'no public check — manual verification needed');
  }

  const provider = new HttpCheckProvider(svc.checkProbe, { timeoutMs: opts.timeoutMs });
  return resolveAvailability(name, svc, provider, opts.timeoutMs);
}

function mkUnverified(svc: ServiceDescriptor, name: Handle, reason: string): AvailabilityResult {
  const source =
    svc.mode === 'test'
      ? ({ kind: 'test' } as const)
      : ({ kind: 'platform', via: svc.capability === 'api' ? 'api' : 'browser' } as const);
  return { service: svc.id, name, state: 'unverified', reason, source, checkedAt: Date.now() };
}

/**
 * Run availability checks for `name` across `services` with bounded concurrency
 * and rate-limit politeness. `onResult` streams each result as it completes.
 */
export async function runAvailabilityCheck(
  name: Handle,
  services: ServiceDescriptor[],
  opts: CheckRunOptions = DEFAULT_RUN_OPTIONS,
  onResult?: (r: AvailabilityResult) => void,
): Promise<AvailabilityReport> {
  const startedAt = Date.now();
  const results: AvailabilityResult[] = [];
  const queue = [...services];
  let lastStart = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const svc = queue.shift();
      if (!svc) return;

      // Simple global pacing so we don't hammer hosts.
      const now = Date.now();
      const wait = Math.max(0, lastStart + opts.minDelayMs - now);
      lastStart = now + wait;
      if (wait > 0) await delay(wait);

      const result = await resolveOne(name, svc, opts);
      results.push(result);
      onResult?.(result);
    }
  };

  const workers = Array.from({ length: Math.max(1, opts.concurrency) }, () => worker());
  await Promise.all(workers);

  // Extra descriptors used for the summary (domains + email).
  const extraDescriptors: ServiceDescriptor[] = [];

  // Domain checks (RDAP), paced the same way.
  const tlds = opts.domains ?? [];
  for (const tld of tlds) {
    const now = Date.now();
    const wait = Math.max(0, lastStart + opts.minDelayMs - now);
    lastStart = now + wait;
    if (wait > 0) await delay(wait);
    const result = await checkDomain(name, tld, opts.timeoutMs);
    results.push(result);
    extraDescriptors.push(domainDescriptor(tld));
    onResult?.(result);
  }

  // Email targets (honest unverified/manual — no public check).
  if (opts.email) {
    for (const p of EMAIL_PROVIDERS) {
      const result = checkEmail(name, p.id, p.displayName);
      results.push(result);
      extraDescriptors.push(emailDescriptor(p.id, p.displayName));
      onResult?.(result);
    }
  }

  const finishedAt = Date.now();
  return {
    name,
    startedAt,
    finishedAt,
    results,
    summary: summarize(results, [...services, ...extraDescriptors]),
  };
}

function summarize(
  results: AvailabilityResult[],
  services: ServiceDescriptor[],
): AvailabilityReport['summary'] {
  const byId = new Map(services.map((s) => [s.id, s]));
  let available = 0,
    taken = 0,
    invalid = 0,
    unverified = 0,
    skippedAuthRequired = 0,
    skippedManual = 0;

  for (const r of results) {
    switch (r.state) {
      case 'available':
        available++;
        break;
      case 'taken':
        taken++;
        break;
      case 'invalid':
        invalid++;
        break;
      case 'unverified': {
        unverified++;
        const method = byId.get(r.service)?.checkMethod;
        if (method === 'auth-required') skippedAuthRequired++;
        else if (method === 'manual') skippedManual++;
        break;
      }
    }
  }
  return { available, taken, invalid, unverified, skippedAuthRequired, skippedManual };
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
