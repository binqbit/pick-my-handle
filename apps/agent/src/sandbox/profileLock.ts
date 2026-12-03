import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { join } from 'node:path';

export const PROFILE_LOCK_FILE = '.pmh-profile.lock';

const log = (msg: string) => console.log(`[sandbox] ${msg}`);

/**
 * True when `pid` on `host` is a live process we could be competing with.
 * A different host name can never be ours (Chrome refuses it too), so it is
 * reported as not alive. EPERM means the process exists but is not ours.
 */
export function isPidAlive(host: string | undefined, pid: number): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  if (host !== osHostname()) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class LockHeldError extends Error {
  readonly workspaceId: string;
  constructor(workspaceId: string) {
    super(
      `profile in use: workspace "${workspaceId}" is already locked by a live process ` +
        `(or by a process on another host, which is treated as held)`,
    );
    this.name = 'LockHeldError';
    this.workspaceId = workspaceId;
  }
}

export interface ProfileLockHandle {
  readonly workspaceId: string;
  readonly profileDir: string;
  release(): Promise<void>;
}

interface LockFileContent {
  pid: number;
  hostname: string;
}

function readLockFile(path: string): LockFileContent | null {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<LockFileContent>;
    if (typeof v.pid === 'number' && typeof v.hostname === 'string') {
      return { pid: v.pid, hostname: v.hostname };
    }
  } catch {
    /* unreadable or corrupt: treat as stale */
  }
  return null;
}

/** Exclusive per-workspace profile lock: in-memory map plus a lock file. */
export class ProfileLockRegistry {
  private readonly held = new Map<string, ProfileLockHandle>();

  isLocked(workspaceId: string): boolean {
    return this.held.has(workspaceId);
  }

  async acquire(workspaceId: string, profileDir: string): Promise<ProfileLockHandle> {
    if (this.held.has(workspaceId)) throw new LockHeldError(workspaceId);

    mkdirSync(profileDir, { recursive: true });
    const path = join(profileDir, PROFILE_LOCK_FILE);
    const body = JSON.stringify({ pid: process.pid, hostname: osHostname() });

    // Reserve the in-memory slot synchronously so concurrent callers lose.
    let released = false;
    const handle: ProfileLockHandle = {
      workspaceId,
      profileDir,
      release: async () => {
        if (released) return;
        released = true;
        if (this.held.get(workspaceId) === handle) this.held.delete(workspaceId);
        const cur = readLockFile(path);
        if (cur && cur.pid === process.pid && cur.hostname === osHostname()) {
          try {
            unlinkSync(path);
          } catch {
            /* already gone */
          }
        }
      },
    };
    this.held.set(workspaceId, handle);

    try {
      for (let attempt = 0; ; attempt++) {
        try {
          writeFileSync(path, body, { flag: 'wx' });
          return handle;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 1) throw e;
        }
        const owner = readLockFile(path);
        // Stale only when unreadable, or on this host with a dead PID. Our own
        // pid with no in-memory entry (before this call) is a leftover. A lock
        // from another host cannot be checked, so it is treated as held.
        const held =
          owner !== null &&
          (owner.hostname !== osHostname() ||
            (owner.pid !== process.pid && isPidAlive(owner.hostname, owner.pid)));
        if (held) throw new LockHeldError(workspaceId);
        try {
          unlinkSync(path);
        } catch {
          /* raced with another remover; retry will decide */
        }
        log(`removed stale profile lock for workspace "${workspaceId}" in ${profileDir}`);
      }
    } catch (e) {
      released = true;
      if (this.held.get(workspaceId) === handle) this.held.delete(workspaceId);
      throw e;
    }
  }
}
