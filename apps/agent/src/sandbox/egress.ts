import { isIP } from 'node:net';
import type { EgressCheck } from './types.js';

export const DEFAULT_ECHO_URL = 'https://api.ipify.org?format=json';

export interface DetectEgressOptions {
  /** Per-attempt timeout. Default 10000. */
  timeoutMs?: number;
  /** Extra attempts after the first. Default 2 (3 attempts total). */
  retries?: number;
  /** Echo endpoint. Accepts plain-text IP or JSON `{ "ip": "..." }`. */
  url?: string;
}

function parseIp(body: string): string | null {
  const text = body.trim();
  let candidate = text;
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { ip?: unknown };
      candidate = typeof parsed.ip === 'string' ? parsed.ip.trim() : '';
    } catch {
      return null;
    }
  }
  return isIP(candidate) !== 0 ? candidate : null;
}

async function attempt(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res.ok) return null;
    return parseIp(await res.text());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Detects the external egress IP (Req 7.2). Makes up to `retries + 1`
 * attempts, stops at the first valid IP, and returns `ip: null` when all
 * attempts fail (Req 7.3). Never throws.
 */
export async function detectEgressIp(
  fetchImpl: typeof fetch,
  opts: DetectEgressOptions = {},
): Promise<EgressCheck> {
  const timeoutMs = opts.timeoutMs ?? 10000;
  const retries = opts.retries ?? 2;
  const url = opts.url ?? DEFAULT_ECHO_URL;
  let ip: string | null = null;
  for (let i = 0; i <= retries; i++) {
    ip = await attempt(fetchImpl, url, timeoutMs);
    if (ip !== null) break;
  }
  return { ip, checkedAt: new Date().toISOString() };
}

/** True iff both values are defined and differ (Req 7.5). */
export function didEgressChange(
  prev: string | null | undefined,
  next: string | null | undefined,
): boolean {
  return prev != null && next != null && prev !== next;
}
