import { afterEach, describe, expect, it } from 'vitest';

import { verifyAuthAfter } from './authCheck.js';
import { AUTH_SELECTORS } from './authProbe.js';
import { setDiagSink } from './diagLog.js';

let restoreSink: (() => void) | null = null;

function captureLogs(): Record<string, unknown>[] {
  const lines: Record<string, unknown>[] = [];
  restoreSink = setDiagSink((line) => lines.push(JSON.parse(line)));
  return lines;
}

afterEach(() => {
  restoreSink?.();
  restoreSink = null;
});

const sandboxWith = (has: (s: string) => Promise<boolean>) => ({ hasSelector: has });

describe('verifyAuthAfter', () => {
  it('logs auth-preserved when a marker is present', async () => {
    const logs = captureLogs();
    const outcome = await verifyAuthAfter(
      'reconnect',
      sandboxWith(async (s) => s === AUTH_SELECTORS[0]),
      {
        workspaceId: 'ws1',
      },
    );
    expect(outcome).toBe('preserved');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      event: 'auth-preserved',
      workspaceId: 'ws1',
      kind: 'reconnect',
      step: 'reconnect',
    });
  });

  it('logs auth-lost with step, Launch_Args and Egress_IP', async () => {
    const logs = captureLogs();
    const outcome = await verifyAuthAfter(
      'restore',
      sandboxWith(async () => false),
      {
        workspaceId: 'ws2',
        step: 'node:login',
        launchArgs: () => ['--user-data-dir=/tmp/p', '--no-first-run'],
        egressIp: () => '203.0.113.7',
      },
    );
    expect(outcome).toBe('lost');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      event: 'auth-lost',
      workspaceId: 'ws2',
      kind: 'restore',
      step: 'node:login',
      egressIp: '203.0.113.7',
    });
    expect(Array.isArray(logs[0]?.launchArgs)).toBe(true);
    expect(logs[0]?.launchArgs).toContain('--no-first-run');
  });

  it('uses "unavailable" markers when Launch_Args/Egress_IP are unknown', async () => {
    const logs = captureLogs();
    await verifyAuthAfter(
      'restore',
      sandboxWith(async () => false),
      {
        workspaceId: 'ws3',
        launchArgs: () => {
          throw new Error('no process');
        },
        egressIp: null,
      },
    );
    expect(logs[0]).toMatchObject({
      event: 'auth-lost',
      launchArgs: 'unavailable',
      egressIp: 'unavailable',
    });
  });

  it('logs a timeout entry (never preserved) when the check does not finish in time', async () => {
    const logs = captureLogs();
    const outcome = await verifyAuthAfter(
      'reconnect',
      sandboxWith(() => new Promise<boolean>(() => undefined)),
      {
        workspaceId: 'ws4',
        step: 'reconnect',
        timeoutMs: 20,
      },
    );
    expect(outcome).toBe('timeout');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      event: 'auth-check-timeout',
      step: 'reconnect',
      workspaceId: 'ws4',
    });
    expect(logs.some((l) => l.event === 'auth-preserved')).toBe(false);
  });

  it('never throws, even with a broken sandbox', async () => {
    captureLogs();
    const broken = {} as unknown as { hasSelector: (s: string) => Promise<boolean> };
    await expect(verifyAuthAfter('restore', broken, { workspaceId: 'ws5' })).resolves.toBe('lost');
  });
});
