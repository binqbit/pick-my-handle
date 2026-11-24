import {
  resolveAvailability,
  type AvailabilityResult,
  type Handle,
  type ServiceDescriptor,
} from '@pmh/core';
import { HttpCheckProvider } from './httpProvider.js';
import { checkDomain, domainDescriptor } from './domainChecker.js';

export interface CheckRunOptions {
  /** Max concurrent probes. */
  concurrency: number;
  /** Per-request timeout. */
  timeoutMs: number;
  /** Minimum delay between successive probe starts (rate-limit politeness). */
  minDelayMs: number;
  /** TLDs to check as domains (RDAP). Empty => no domain checks. */
  domains?: string[];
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
/** Display priority of a service category (lower = checked sooner). */
const CATEGORY_PRIORITY: Record<string, number> = {
  social: 0,
  developer: 1,
  content: 2,
  professional: 3,
  commerce: 4,
  gaming: 5,
  messaging: 6,
};

/** A unit of work in the priority queue: a catalog service OR a domain TLD. */
type CheckTask =
  | { kind: 'service'; descriptor: ServiceDescriptor }
  | { kind: 'domain'; tld: string };

export async function runAvailabilityCheck(
  name: Handle,
  services: ServiceDescriptor[],
  opts: CheckRunOptions = DEFAULT_RUN_OPTIONS,
  onResult?: (r: AvailabilityResult) => void,
): Promise<AvailabilityReport> {
  const startedAt = Date.now();
  const results: AvailabilityResult[] = [];
  let lastStart = 0;

  // Build ONE priority-ordered task list matching the UI's top-to-bottom order:
  //   1) domains (shown first) → 2) services in display-category order.
  // A bounded worker pool then dispatches them in this order, so higher-priority
  // targets start first while still running several in parallel.
  const domainTasks: CheckTask[] = (opts.domains ?? []).map((tld) => ({ kind: 'domain', tld }));
  const serviceTasks: CheckTask[] = [...services]
    .sort(
      (a, b) =>
        (CATEGORY_PRIORITY[a.category ?? 'social'] ?? 99) -
        (CATEGORY_PRIORITY[b.category ?? 'social'] ?? 99),
    )
    .map((descriptor) => ({ kind: 'service', descriptor }));
  const queue: CheckTask[] = [...domainTasks, ...serviceTasks];

  const extraDescriptors: ServiceDescriptor[] = domainTasks.map((t) =>
    domainDescriptor((t as { tld: string }).tld),
  );

  const worker = async (): Promise<void> => {
    for (;;) {
      const task = queue.shift();
      if (!task) return;

      // Simple global pacing so we don't hammer hosts.
      const now = Date.now();
      const wait = Math.max(0, lastStart + opts.minDelayMs - now);
      lastStart = now + wait;
      if (wait > 0) await delay(wait);

      const result =
        task.kind === 'domain'
          ? await checkDomain(name, task.tld, opts.timeoutMs)
          : await resolveOne(name, task.descriptor, opts);
      results.push(result);
      onResult?.(result);
    }
  };

  const workers = Array.from({ length: Math.max(1, opts.concurrency) }, () => worker());
  await Promise.all(workers);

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
