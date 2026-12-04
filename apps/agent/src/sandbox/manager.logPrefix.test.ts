import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearStaleProfileLocks } from './manager.js';

// `log` is module-private; it is observed through the public clearStaleProfileLocks.
describe('[sandbox] log prefix (Req 4.6)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prints "[sandbox] <msg>" via console.log', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pmh-lock-'));
    try {
      // Dangling lock from a foreign host with a dead pid: treated as stale.
      symlinkSync('no-such-host-999999', join(dir, 'SingletonLock'));
      const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      clearStaleProfileLocks(dir);
      expect(spy).toHaveBeenCalledWith(`[sandbox] removed stale profile locks in ${dir}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
