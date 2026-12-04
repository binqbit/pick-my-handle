/**
 * DiagnosticStore: persists Diagnostic_Records for login failures
 * (Req 11.8-11.10, 12.10, 12.11) under <dataDir>/diagnostics/:
 *   - records.jsonl          one redacted record per line
 *   - screenshots/<id>.png   redacted screenshot referenced by the record
 *
 * Files live outside any run-scoped directory, so records survive the end of
 * the run. Every text field, the Launch_Args and the screenshot pass through
 * the Redactor first. Fail-closed: if any redaction fails the whole record is
 * discarded, nothing is written, and an error is returned.
 */
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { diagField } from './diagLog.js';
import { errorMessage } from '../shared/errors.js';
import { redactLaunchArgs, redactScreenshot, redactText } from './redactor.js';
import type { DiagnosticRecord } from './types.js';

/** Input for a login-failure record. Optional values get explicit markers. */
export interface DiagnosticRecordInput {
  workspaceId: DiagnosticRecord['workspaceId'];
  browserVersion?: string | null;
  driverName?: string | null;
  driverVersion?: string | null;
  launchArgs?: string[] | null;
  profileId: string;
  pid?: number | null;
  egressIp?: string | null;
  step: string;
  errorText?: string | null;
  /** Raw PNG; redacted before storage. */
  screenshot?: Buffer | null;
  createdAt?: string;
}

/** Shape of one stored JSONL line (screenshot is stored as a separate file). */
export interface StoredDiagnosticRecord extends Omit<DiagnosticRecord, 'screenshot'> {
  id: string;
  /** Path relative to <dataDir>/diagnostics, or null when no screenshot. */
  screenshotFile: string | null;
}

export type SaveDiagnosticResult =
  { ok: true; record: StoredDiagnosticRecord } | { ok: false; error: string };

export const REDACTION_FAILED_ERROR = 'diagnostic record discarded: redaction failed';

export class DiagnosticStore {
  private readonly dir: string;
  private readonly recordsFile: string;

  constructor(dataDir: string) {
    this.dir = resolve(dataDir, 'diagnostics');
    this.recordsFile = join(this.dir, 'records.jsonl');
  }

  /**
   * Redacts and persists a login-failure record. Returns an error (and stores
   * nothing) if redaction fails or the write fails.
   */
  async save(input: DiagnosticRecordInput): Promise<SaveDiagnosticResult> {
    const redacted = await redactRecord(input);
    if (!redacted) return { ok: false, error: REDACTION_FAILED_ERROR };
    const { record, screenshot } = redacted;

    let screenshotPath: string | null = null;
    try {
      await mkdir(this.dir, { recursive: true });
      if (screenshot) {
        await mkdir(join(this.dir, 'screenshots'), { recursive: true });
        screenshotPath = join(this.dir, record.screenshotFile as string);
        await writeFile(screenshotPath, screenshot);
      }
      await appendFile(this.recordsFile, `${JSON.stringify(record)}\n`, 'utf8');
      return { ok: true, record };
    } catch (err) {
      if (screenshotPath) await unlink(screenshotPath).catch(() => undefined);
      const msg = redactText(errorMessage(err));
      return {
        ok: false,
        error: `diagnostic record not stored: ${msg.ok ? msg.value : 'write failed'}`,
      };
    }
  }

  /** Reads all stored records; corrupt lines are skipped. */
  async list(): Promise<StoredDiagnosticRecord[]> {
    let raw: string;
    try {
      raw = await readFile(this.recordsFile, 'utf8');
    } catch {
      return [];
    }
    const out: StoredDiagnosticRecord[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as StoredDiagnosticRecord);
      } catch {
        // skip corrupt line
      }
    }
    return out;
  }

  /** Absolute path of a record's screenshot, or null. */
  screenshotPath(record: StoredDiagnosticRecord): string | null {
    return record.screenshotFile ? join(this.dir, record.screenshotFile) : null;
  }
}

/** Redacts every field; returns null if any redaction fails (fail-closed). */
async function redactRecord(
  input: DiagnosticRecordInput,
): Promise<{ record: StoredDiagnosticRecord; screenshot: Buffer | null } | null> {
  try {
    const text = (v: string): string | null => {
      const r = redactText(v);
      return r.ok ? r.value : null;
    };

    const fields = {
      workspaceId: text(diagField(input.workspaceId, 'unknown')),
      browserVersion: text(diagField(input.browserVersion, 'unavailable')),
      driverName: text(diagField(input.driverName, 'unknown')),
      driverVersion: text(diagField(input.driverVersion, 'unknown')),
      profileId: text(diagField(input.profileId, 'unknown')),
      step: text(diagField(input.step, 'unknown')),
    };
    if (Object.values(fields).some((v) => v === null)) return null;

    let egressIp: string | null = null;
    if (typeof input.egressIp === 'string' && input.egressIp.trim() !== '') {
      egressIp = text(input.egressIp);
      if (egressIp === null) return null;
    }

    let errorText: string | undefined;
    if (typeof input.errorText === 'string') {
      const r = text(input.errorText);
      if (r === null) return null;
      errorText = r;
    }

    let launchArgs: string[] = [];
    if (input.launchArgs != null) {
      const r = redactLaunchArgs(input.launchArgs);
      if (!r.ok) return null;
      launchArgs = r.value;
    }

    let screenshot: Buffer | null = null;
    if (input.screenshot != null) {
      const r = await redactScreenshot(input.screenshot);
      if (!r.ok || !r.value) return null;
      screenshot = r.value;
    }

    const id = randomUUID();
    const pid =
      typeof input.pid === 'number' && Number.isInteger(input.pid) && input.pid > 0
        ? input.pid
        : null;
    const record: StoredDiagnosticRecord = {
      id,
      workspaceId: fields.workspaceId as string,
      browserVersion: fields.browserVersion as string,
      driverName: fields.driverName as string,
      driverVersion: fields.driverVersion as string,
      launchArgs,
      profileId: fields.profileId as string,
      pid,
      egressIp,
      step: fields.step as string,
      ...(errorText !== undefined ? { errorText } : {}),
      screenshotFile: screenshot ? `screenshots/${id}.png` : null,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    return { record, screenshot };
  } catch {
    return null;
  }
}
