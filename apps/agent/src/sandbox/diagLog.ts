/**
 * diagLog: single entry point for diagnostic log records of a Browser_Session
 * (Req 14.1-14.3, 14.6). Every text field passes through `redactText` before
 * it is written. Fail-closed: if redaction fails the whole entry is dropped
 * and a separate "redaction failed" entry (session id, no content) is written.
 */
import { redactLaunchArgs, redactText } from './redactor.js';
import type { WorkspaceId } from './types.js';

export type DiagValue =
  string | number | boolean | null | undefined | DiagValue[] | { [key: string]: DiagValue };

export interface DiagEntry {
  /** Short event name, e.g. "session-start", "stale lock released". */
  event: string;
  /** Session / workspace identifier used if the entry has to be dropped. */
  sessionId?: string;
  [key: string]: DiagValue;
}

export type DiagSink = (line: string) => void;

let sink: DiagSink = (line) => console.log(line);

/** Replace the output sink (used by tests); returns a restore function. */
export function setDiagSink(next: DiagSink): () => void {
  const prev = sink;
  sink = next;
  return () => {
    sink = prev;
  };
}

const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Returns false if any text field failed redaction. */
function redactValue(v: DiagValue): { ok: boolean; value: DiagValue } {
  if (typeof v === 'string') {
    const r = redactText(v);
    return { ok: r.ok, value: r.ok ? r.value : null };
  }
  if (Array.isArray(v)) {
    const out: DiagValue[] = [];
    for (const item of v) {
      const r = redactValue(item);
      if (!r.ok) return { ok: false, value: null };
      out.push(r.value);
    }
    return { ok: true, value: out };
  }
  if (v !== null && typeof v === 'object') {
    const out: { [key: string]: DiagValue } = {};
    for (const [k, item] of Object.entries(v)) {
      const rk = redactText(k);
      const r = redactValue(item);
      if (!rk.ok || !r.ok) return { ok: false, value: null };
      out[rk.value] = r.value;
    }
    return { ok: true, value: out };
  }
  return { ok: true, value: v };
}

function write(record: Record<string, unknown>): void {
  try {
    sink(JSON.stringify(record));
  } catch {
    // Logging must never break the Browser_Session.
  }
}

/** Writes a redacted diagnostic entry; returns true if the entry was written. */
export function diagLog(entry: DiagEntry): boolean {
  let ok = false;
  let value: DiagValue = null;
  try {
    const r = redactValue(entry as DiagValue);
    ok = r.ok;
    value = r.value;
  } catch {
    ok = false;
  }
  if (!ok) {
    const id =
      typeof entry?.sessionId === 'string' && SAFE_ID.test(entry.sessionId)
        ? entry.sessionId
        : 'unknown';
    write({ event: 'redaction failed', sessionId: id, at: new Date().toISOString() });
    return false;
  }
  write({ at: new Date().toISOString(), ...(value as Record<string, unknown>) });
  return true;
}

/** Diagnostic field: the real value, or an explicit marker. Never an empty string. */
export function diagField(
  value: string | number | null | undefined,
  marker: 'unavailable' | 'unknown' = 'unavailable',
): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : marker;
  if (typeof value === 'string' && value.trim() !== '') return value;
  return marker;
}

export interface SessionStartInput {
  workspaceId: WorkspaceId;
  pid?: number | null;
  profilePath?: string | null;
  chromeVersion?: string | null;
  playwrightVersion?: string | null;
  driver?: string | null;
  launchArgs?: string[] | null;
  egressIp?: string | null;
}

/** Builds the session-start record (Req 4.8, 12.11, 14.1, 14.2, 14.3). */
export function buildSessionStartRecord(input: SessionStartInput): DiagEntry {
  let launchArgs: DiagValue = 'unavailable';
  if (Array.isArray(input.launchArgs)) {
    const r = redactLaunchArgs(input.launchArgs);
    // On failure keep the marker: never log unredacted args.
    launchArgs = r.ok ? r.value : 'unavailable';
  }
  return {
    event: 'session-start',
    sessionId: input.workspaceId,
    workspaceId: input.workspaceId,
    pid: diagField(input.pid),
    profilePath: diagField(input.profilePath),
    chromeVersion: diagField(input.chromeVersion),
    playwrightVersion: diagField(input.playwrightVersion),
    driver: diagField(input.driver, 'unknown'),
    launchArgs,
    egressIp: diagField(input.egressIp),
  };
}

/** Convenience: build and write the session-start record. */
export function logSessionStart(input: SessionStartInput): boolean {
  return diagLog(buildSessionStartRecord(input));
}
