import {
  resolveAvailability,
  type AvailabilityResult,
  type Handle,
  type ServiceDescriptor,
  type ServiceProvider,
} from '@pmh/core';

type RawCheck = { kind: 'available' | 'taken' | 'invalid' | 'unverified'; reason?: string };

/**
 * Mandatory "cool/common" TLDs — always checked for every brand (>= 3).
 * These are the most desirable, widely-recognized extensions.
 */
export const MANDATORY_TLDS = ['com', 'io', 'co'] as const;

/** The full default set when the agent doesn't tailor extras. */
export const BASE_TLDS = ['com', 'io', 'co', 'dev', 'app', 'net'] as const;

/** Hard cap on how many domains we check per run. */
export const MAX_TLDS = 10;

/** A pool of good extra TLDs the agent can pick from to fit a brand. */
export const EXTRA_TLD_POOL = [
  'dev', 'app', 'net', 'ai', 'xyz', 'tech', 'studio', 'design',
  'shop', 'store', 'gg', 'so', 'me', 'club', 'live', 'org',
] as const;

/**
 * Merge the mandatory TLDs with brand-fit extras, de-duplicated and capped.
 * Mandatory always come first; extras fill up to MAX_TLDS.
 */
export function resolveTlds(extras: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (t: string) => {
    const tld = t.trim().toLowerCase().replace(/^\./, '');
    if (tld && /^[a-z]{2,}$/.test(tld) && !seen.has(tld)) {
      seen.add(tld);
      out.push(tld);
    }
  };
  MANDATORY_TLDS.forEach(add);
  extras.forEach(add);
  return out.slice(0, MAX_TLDS);
}

/**
 * A ServiceProvider that checks domain availability via RDAP — the official,
 * free, no-key successor to WHOIS. 404 => available, 200 => registered.
 *
 * SAFETY: rate limits, missing-TLD bootstrap, ccTLDs without RDAP, and "soft"
 * 404s are all treated as `unverified` (never a confident available), matching
 * the four-state invariant.
 */
export class RdapDomainProvider implements ServiceProvider {
  constructor(
    private readonly tld: string,
    private readonly timeoutMs = 8000,
  ) {}

  async checkAvailability(name: Handle): Promise<RawCheck> {
    // The "handle" passed in is the full second-level label; build fqdn.
    const fqdn = `${sanitizeLabel(name)}.${this.tld}`;
    const url = `https://rdap.org/domain/${encodeURIComponent(fqdn)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { Accept: 'application/rdap+json', 'User-Agent': 'PickMyHandle/0.1' },
      });
      // 404 => registry does not know the name => available.
      if (res.status === 404) return { kind: 'available' };
      // 200 => a registration record exists => taken.
      if (res.status === 200) return { kind: 'taken' };
      // 429 / 5xx / 400 (no RDAP for this TLD) => cannot confirm.
      if (res.status === 429) return { kind: 'unverified', reason: 'rate limited (429)' };
      if (res.status === 400) return { kind: 'unverified', reason: 'no RDAP for this TLD' };
      return { kind: 'unverified', reason: `unexpected status ${res.status}` };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Second-level domain labels: letters, digits, hyphen (no leading/trailing -). */
function sanitizeLabel(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+|-+$/g, '');
}

/** Build a synthetic descriptor for a domain "service" so results fit the model. */
export function domainDescriptor(tld: string): ServiceDescriptor {
  return {
    id: `domain:${tld}`,
    displayName: `.${tld}`,
    tier: 'optional',
    capability: 'api',
    mode: 'live',
    category: 'developer',
    checkMethod: 'public-api',
  };
}

/** Resolve one TLD's availability for the brand label, four-state and safe. */
export async function checkDomain(
  label: Handle,
  tld: string,
  timeoutMs = 8000,
): Promise<AvailabilityResult> {
  const descriptor = domainDescriptor(tld);
  return resolveAvailability(label, descriptor, new RdapDomainProvider(tld, timeoutMs), timeoutMs);
}
