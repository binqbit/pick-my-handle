import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiagnosticStore, REDACTION_FAILED_ERROR } from './diagnosticStore.js';
import { REDACTED } from './redactor.js';

describe('DiagnosticStore', () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'pmh-diag-'));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('stores a redacted login-failure record and its screenshot', async () => {
    const store = new DiagnosticStore(dataDir);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const res = await store.save({
      workspaceId: 'ws-1',
      browserVersion: '131.0.6778.33',
      driverName: 'playwright',
      driverVersion: '1.64.1',
      launchArgs: ['--proxy-server=http://user:hunter2@proxy:8080', '--lang=en-US'],
      profileId: 'profile-ws-1',
      pid: 4242,
      egressIp: '203.0.113.7',
      step: 'gmail:password-submit',
      errorText: 'login failed, Cookie: SID=abc123secret; password=hunter2',
      screenshot: png,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Survives a fresh store instance (persisted on disk, not in memory).
    const [stored] = await new DiagnosticStore(dataDir).list();
    expect(stored).toEqual(res.record);
    if (!stored) throw new Error('expected a stored record');
    expect(stored.launchArgs).toEqual([`--proxy-server=${REDACTED}`, '--lang=en-US']);
    expect(stored.errorText).not.toContain('abc123secret');
    expect(stored.errorText).not.toContain('hunter2');
    expect(stored.pid).toBe(4242);
    expect(stored.egressIp).toBe('203.0.113.7');
    expect(stored.step).toBe('gmail:password-submit');

    const shot = store.screenshotPath(stored);
    expect(shot).not.toBeNull();
    expect(await readFile(shot as string)).toEqual(png);

    const raw = await readFile(join(dataDir, 'diagnostics', 'records.jsonl'), 'utf8');
    expect(raw).not.toContain('hunter2');
  });

  it('records driver version as `unknown` and keeps the record', async () => {
    const store = new DiagnosticStore(dataDir);
    const res = await store.save({
      workspaceId: 'ws-2',
      driverName: 'rebrowser-playwright',
      driverVersion: '',
      profileId: 'p2',
      step: 'instagram:login',
    });
    expect(res.ok).toBe(true);
    const [stored] = await store.list();
    if (!stored) throw new Error('expected a stored record');
    expect(stored.driverName).toBe('rebrowser-playwright');
    expect(stored.driverVersion).toBe('unknown');
    expect(stored.browserVersion).toBe('unavailable');
    expect(stored.screenshotFile).toBeNull();
  });

  it('discards the record and returns an error when redaction fails', async () => {
    const store = new DiagnosticStore(dataDir);
    // Empty buffer makes redactScreenshot fail.
    const badShot = await store.save({
      workspaceId: 'ws-3',
      driverName: 'playwright',
      profileId: 'p3',
      step: 'login',
      errorText: 'password=hunter2',
      screenshot: Buffer.alloc(0),
    });
    // Non-string launch arg makes redactLaunchArgs fail.
    const badArgs = await store.save({
      workspaceId: 'ws-3',
      driverName: 'playwright',
      profileId: 'p3',
      step: 'login',
      launchArgs: [42 as unknown as string],
    });

    expect(badShot).toEqual({ ok: false, error: REDACTION_FAILED_ERROR });
    expect(badArgs).toEqual({ ok: false, error: REDACTION_FAILED_ERROR });
    expect(await store.list()).toEqual([]);
    await expect(readdir(join(dataDir, 'diagnostics'))).rejects.toThrow();
  });
});
