import type { Handle } from "./types.js";

/**
 * How a service's handle availability can be checked.
 *
 *   public-http  — fetch a unique profile URL and interpret the response
 *                  (status code / body text / redirect). No auth.
 *   public-api   — hit a public JSON/REST endpoint that answers existence.
 *   auth-required — can only be checked while authenticated (NEXT RELEASE).
 *   manual       — no reliable public signal; the user confirms by hand.
 */
export type CheckMethod = "public-http" | "public-api" | "auth-required" | "manual";

/**
 * A declarative probe describing the single HTTP request to make and how to
 * interpret the response into availability. Inspired by the Sherlock site
 * manifest model (unique-URL-per-username), hardened so ambiguous/blocked
 * responses resolve to `unverified` rather than a confident answer.
 */
export interface CheckProbe {
  /** URL template; `{handle}` is replaced with the (encoded) handle. */
  urlTemplate: string;
  /** HTTP method for the probe. HEAD is cheapest when status alone suffices. */
  httpMethod?: "GET" | "HEAD";
  /**
   * How to read the response:
   *   status       — 200-class => taken, 404 => available (default)
   *   errorMessage — body CONTAINS `takenWhenBodyIncludes` => taken,
   *                  CONTAINS `availableWhenBodyIncludes` => available
   *   redirect     — a redirect to signup/home => available; 200 profile => taken
   */
  detect?: "status" | "errorMessage" | "redirect";
  /** For detect="status": extra codes that mean "taken" beyond 200/2xx. */
  takenStatusCodes?: number[];
  /** For detect="status": extra codes that mean "available" beyond 404. */
  availableStatusCodes?: number[];
  /** For detect="errorMessage". */
  availableWhenBodyIncludes?: string;
  takenWhenBodyIncludes?: string;
  /**
   * For detect="errorMessage": what the ABSENCE of all configured markers
   * means. Default is "unverified" (safe: we only answer when a marker matches).
   * Set to "available" / "taken" ONLY for sites where a single definitive
   * marker is present exactly when the handle is taken/free and reliably
   * absent otherwise (e.g. Telegram's `tgme_page_extra`).
   */
  absenceMeans?: "available" | "taken" | "unverified";
  /** Optional headers (e.g. an Accept header for a JSON API). */
  headers?: Record<string, string>;
}

/** Minimal, transport-agnostic view of an HTTP response the detector reasons over. */
export interface ProbeResponse {
  status: number;
  /** Final URL after redirects (differs from request URL when redirected). */
  finalUrl: string;
  /** Whether any redirect occurred. */
  redirected: boolean;
  /** Response body (may be empty when only status is needed). */
  body: string;
}

/** Outcome of interpreting a probe, before it becomes a four-state result. */
export type ProbeVerdict =
  | { kind: "available" }
  | { kind: "taken" }
  | { kind: "unverified"; reason: string };

/** Build the concrete probe URL for a handle. */
export function buildProbeUrl(template: string, handle: Handle): string {
  return template.replace(/\{handle\}/g, encodeURIComponent(handle));
}

/**
 * Interpret a probe response into a verdict.
 *
 * SAFETY: anything that is not a confident available/taken signal is
 * `unverified` with a reason — a block page, bot wall, 429, 5xx, or an
 * unexpected status never becomes a confident answer. (Design Property 1)
 *
 * @postcondition verdict.kind ∈ {available, taken, unverified}; ambiguous or
 *   anti-bot responses are always `unverified`.
 */
export function interpretProbe(probe: CheckProbe, res: ProbeResponse): ProbeVerdict {
  // Rate-limited or server errors are never a confident answer.
  if (res.status === 429) return { kind: "unverified", reason: "rate limited (429)" };
  if (res.status >= 500) return { kind: "unverified", reason: `server error (${res.status})` };
  // Auth walls / forbidden => cannot confirm publicly.
  if (res.status === 401 || res.status === 403) {
    return { kind: "unverified", reason: `blocked or auth required (${res.status})` };
  }

  const detect = probe.detect ?? "status";

  switch (detect) {
    case "status": {
      const takenCodes = new Set([200, 201, 202, 203, 204, 206, ...(probe.takenStatusCodes ?? [])]);
      const availCodes = new Set([404, 410, ...(probe.availableStatusCodes ?? [])]);
      if (availCodes.has(res.status)) return { kind: "available" };
      if (takenCodes.has(res.status)) return { kind: "taken" };
      return { kind: "unverified", reason: `unexpected status ${res.status}` };
    }

    case "errorMessage": {
      const body = res.body;
      if (probe.availableWhenBodyIncludes && body.includes(probe.availableWhenBodyIncludes)) {
        return { kind: "available" };
      }
      if (probe.takenWhenBodyIncludes && body.includes(probe.takenWhenBodyIncludes)) {
        return { kind: "taken" };
      }
      // Neither marker matched. By default we cannot be sure (safe). A site may
      // opt in to a definite meaning of absence when its marker is reliable.
      switch (probe.absenceMeans ?? "unverified") {
        case "available":
          return { kind: "available" };
        case "taken":
          return { kind: "taken" };
        default:
          return { kind: "unverified", reason: "no matching body marker" };
      }
    }

    case "redirect": {
      // A redirect away from the profile URL => the handle is free (signup/home).
      if (res.redirected) return { kind: "available" };
      if (res.status >= 200 && res.status < 300) return { kind: "taken" };
      if (res.status === 404) return { kind: "available" };
      return { kind: "unverified", reason: `unexpected status ${res.status}` };
    }

    default: {
      const _never: never = detect;
      void _never;
      return { kind: "unverified", reason: "unknown detect mode" };
    }
  }
}
