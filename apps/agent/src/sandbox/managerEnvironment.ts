import { spawn, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  unlinkSync,
} from 'node:fs';
import { hostname as osHostname } from 'node:os';
import type { DetectEgressOptions } from './egress.js';
import type {
  ProxySettings,
  ResolveEgressRegion,
  WorkspaceEnvironmentConfig,
} from './environment.js';
import { buildXvfbArgs } from './launchConfig.js';
import { diagLog } from './diagLog.js';
import { isPidAlive, type ProfileLockRegistry } from './profileLock.js';
import { sleep } from '../shared/timing.js';

/** Chrome must be up (or have failed) within this time (Req 10.5). */
export const LAUNCH_TIMEOUT_MS = 30_000;

export interface SandboxManagerOptions {
  headed: boolean;
  dataDir: string;
  /** Optional system browser executable path (overrides bundled Chromium). */
  browserPath?: string | null;
  /**
   * Skip Xvfb entirely and run headless. Default false (Xvfb is preferred).
   * Mainly a seam for integration tests that need the headless path on a host
   * where Xvfb is installed.
   */
  disableXvfb?: boolean;
  /**
   * Test flag: allow Playwright's bundled Chromium when no `browserPath` is
   * set. Without it (and without `disableXvfb`) the official Chrome channel is
   * used.
   */
  allowBundledChromium?: boolean;
  /** Driver_Candidate name (drivers/browserDriver.ts). Default 'playwright'. */
  driver?: string;
  /** Profile lock registry (default: one shared per process). */
  profileLocks?: ProfileLockRegistry;
  /**
   * fetch used for the Egress_IP check (Req 7.2). `null` disables the check.
   * Default: global fetch, except under tests (NODE_ENV=test or VITEST set),
   * where it defaults to `null` so tests never touch the network.
   */
  egressFetch?: typeof fetch | null;
  /** Echo endpoint / timeout / retry settings for the Egress_IP check. */
  egressOptions?: DetectEgressOptions;
  /**
   * Egress_Policy seam (Req 7.1, 7.6, 7.7): the proxy of a Workspace, or null
   * for a direct connection. Read once per Workspace and reused for every
   * launch and Restore of that Workspace in this manager.
   */
  proxyForWorkspace?: (workspaceId: string) => ProxySettings | null;
  /**
   * Locale/timezone configuration of a Workspace (Req 8.4). Null/undefined
   * means no overrides at all (Req 8.1-8.3). When configured, the values of
   * the Egress_IP country are applied, never the configured literals.
   */
  environmentForWorkspace?: (workspaceId: string) => WorkspaceEnvironmentConfig | null;
  /** Egress_IP → country/locale/timezone lookup (Req 8.4, 8.6). */
  resolveEgressRegion?: ResolveEgressRegion;
}

/** Test runs never make real Egress checks unless a fetch is injected. */
export function defaultEgressFetch(): typeof fetch | null {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return null;
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
}

/** Why an Egress check ran (Req 7.2). */
export type EgressTrigger = 'launch' | 'reconnect' | 'restore';

/** UI message when the Egress_IP could not be determined (Req 7.3). */
export const EGRESS_UNKNOWN_MESSAGE =
  'Egress IP unknown: the network exit of this browser session could not be determined.';

/** Which path `reconnectOrRestore` took (Req 2.2, 2.7). */
export type SessionOpenKind = 'reconnect' | 'restore';

/** Message sent to the UI after a Restore (Req 2.8). */
export const RESTORE_WARNING =
  'The browser session was restarted from the saved profile. Previously open tabs and page state may not have been kept.';

/**
 * Session lifecycle signal for the UI (wired to the transport in server.ts).
 * `restored` is only emitted when a previous session existed (see
 * `reconnectOrRestore`); a first-ever launch emits nothing.
 */
export type SandboxSessionEvent =
  | { kind: 'reconnected'; workspaceId: string }
  | { kind: 'restored'; workspaceId: string; message: string }
  /** Egress_IP could not be determined; the session keeps running (Req 7.3). */
  | { kind: 'egress-unknown'; workspaceId: string; message: string }
  /** Egress_IP differs from the previously recorded one (Req 7.5). */
  | { kind: 'egress-changed'; workspaceId: string; previousIp: string; ip: string }
  /** The configured proxy could not be applied; nothing was launched (Req 7.7). */
  | { kind: 'proxy-failed'; workspaceId: string; message: string }
  /** Locale/timezone configured but the Egress_IP region is unknown (Req 8.6). */
  | { kind: 'region-unresolved'; workspaceId: string; message: string };

/** How the sandbox browser is displayed. Never a user-visible display. */
export type DisplayMode = 'xvfb' | 'headless';

export type DisplaySelection =
  { kind: 'xvfb'; display: string } | { kind: 'headless'; reason: string };

/** Variables that could make the browser attach to the user's real session. */
const SESSION_ENV_VARS = [
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'XAUTHLOCALHOSTNAME',
  'NIXOS_OZONE_WL',
  'XDG_SESSION_TYPE',
  'XDG_SESSION_ID',
  'XDG_SESSION_CLASS',
  'DBUS_SESSION_BUS_ADDRESS',
  'GDK_BACKEND',
  'QT_QPA_PLATFORM',
  'OZONE_PLATFORM',
] as const;

const XVFB_CANDIDATES = ['/run/current-system/sw/bin/Xvfb', '/usr/bin/Xvfb'];
const XVFB_MAX_ATTEMPTS = 5;
const XVFB_READY_TIMEOUT_MS = 5000;
const XVFB_POLL_MS = 50;
const STDERR_TAIL_CHARS = 1000;

export const log = (msg: string) => console.log(`[sandbox] ${msg}`);
export const warn = (msg: string) => console.warn(`[sandbox] ${msg}`);

/**
 * Find the Chrome browser process for `userDataDir` in /proc and return its
 * real command line. Persistent contexts expose no `browser().process()`, so
 * this is how the actually-passed Launch_Args are read (Req 4.6, 4.7).
 */
export function readChromeProcess(userDataDir: string): { pid: number; args: string[] } | null {
  const marker = `--user-data-dir=${userDataDir}`;
  let names: string[];
  try {
    names = readdirSync('/proc');
  } catch {
    return null;
  }
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const raw = readFileSync(`/proc/${n}/cmdline`, 'utf8');
      // Chrome rewrites argv into one space-joined string; split it back.
      let args = raw.split('\0').filter(Boolean);
      if (args.length === 1) args = args[0]!.split(' ');
      if (!args.includes(marker) || args.some((a) => a.startsWith('--type='))) continue;
      return { pid: Number(n), args };
    } catch {
      /* process vanished or not readable */
    }
  }
  return null;
}

/**
 * Stop a Chrome left running on `userDataDir` by a previous Agent process
 * (e.g. the Agent was killed and restarted by `tsx watch`). We hold the
 * Profile_Lock at this point, so any browser process on this profile is an
 * orphan: a live Chrome would make the new one hand its URL to the old
 * instance and exit. Only processes whose SingletonLock names this host and
 * that run with exactly this --user-data-dir are touched.
 */
export async function killOrphanChrome(workspaceId: string, userDataDir: string): Promise<void> {
  let pid: number | null = null;
  try {
    const m = /^(.*)-(\d+)$/.exec(readlinkSync(`${userDataDir}/SingletonLock`));
    if (m && m[1] === osHostname() && isPidAlive(m[1], Number(m[2]))) pid = Number(m[2]);
  } catch {
    /* no lock: nothing is running on this profile */
  }
  if (pid === null) return;
  const proc = readChromeProcess(userDataDir);
  if (!proc || proc.pid !== pid) return;
  warn(
    `stopping orphan Chrome pid ${pid} of workspace "${workspaceId}" (left by a previous Agent run)`,
  );
  diagLog({ event: 'orphan-chrome-stopped', sessionId: workspaceId, workspaceId, pid });
  const alive = () => isPidAlive(osHostname(), pid!);
  for (const [sig, waitMs] of [
    ['SIGTERM', 3000],
    ['SIGKILL', 2000],
  ] as const) {
    try {
      process.kill(pid, sig);
    } catch {
      return;
    }
    const end = Date.now() + waitMs;
    while (Date.now() < end) {
      if (!alive()) return;
      await sleep(50);
    }
  }
}

/**
 * Remove Chrome's Singleton{Lock,Cookie,Socket} files left by a crashed run.
 * The lock is a symlink "<host>-<pid>"; it is only removed when that pid is not
 * alive, so a live Chrome using the profile is never disturbed.
 */
export function clearStaleProfileLocks(dir: string): void {
  const lock = `${dir}/SingletonLock`;
  try {
    lstatSync(lock);
  } catch {
    return;
  }
  let alive = false;
  try {
    const m = /^(.*)-(\d+)$/.exec(readlinkSync(lock));
    const pid = Number(m?.[2]);
    // A lock from another host name can never be ours: Chrome refuses it too.
    alive = isPidAlive(m?.[1], pid);
  } catch {
    /* unreadable: treat as stale */
  }
  if (alive) return;
  for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    try {
      // unlink (not rmSync): the lock is a dangling symlink, which rmSync skips.
      unlinkSync(`${dir}/${f}`);
    } catch {
      /* not present */
    }
  }
  log(`removed stale profile locks in ${dir}`);
}

/**
 * Build the browser process environment explicitly: strip every variable that
 * could select the user's real session, then set only the private display.
 * In headless mode DISPLAY stays unset.
 */
export function buildBrowserEnv(
  display?: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...baseEnv };
  for (const k of SESSION_ENV_VARS) delete env[k];
  if (display) {
    env.DISPLAY = display;
    env.XDG_SESSION_TYPE = 'x11';
  }
  return env;
}

export interface StartXvfbResult {
  proc: ChildProcess | null;
  display: string | null;
  /** Why Xvfb is unavailable (set when proc is null). */
  reason?: string;
}

/**
 * Start a private Xvfb and verify it is ready (its X socket exists). Retries on
 * another display number when the process exits early. Returns proc=null with a
 * reason when Xvfb cannot be used.
 */
export async function startXvfb(
  deps: {
    spawnFn?: typeof spawn;
    exists?: (p: string) => boolean;
  } = {},
): Promise<StartXvfbResult> {
  const spawnFn = deps.spawnFn ?? spawn;
  const exists = deps.exists ?? existsSync;
  const bin = XVFB_CANDIDATES.find((p) => exists(p)) ?? 'Xvfb';
  let lastReason = 'unknown failure';

  for (let attempt = 1, picks = 0; attempt <= XVFB_MAX_ATTEMPTS && picks < 100; picks++) {
    const n = 99 + Math.floor(Math.random() * 500);
    if (exists(`/tmp/.X11-unix/X${n}`) || exists(`/tmp/.X${n}-lock`)) continue;
    const display = `:${n}`;
    log(`starting Xvfb on ${display} (attempt ${attempt}/${XVFB_MAX_ATTEMPTS}, bin=${bin})`);
    attempt++;

    let stderrTail = '';
    let failure: string | null = null;
    let unavailable = false;
    let proc: ChildProcess;
    try {
      proc = spawnFn(bin, buildXvfbArgs(display), {
        stdio: ['ignore', 'ignore', 'pipe'],
        detached: false,
      });
    } catch (e) {
      return { proc: null, display: null, reason: `spawn failed: ${(e as Error).message}` };
    }
    proc.stderr?.on('data', (d: Buffer | string) => {
      stderrTail = (stderrTail + String(d)).slice(-STDERR_TAIL_CHARS);
    });
    proc.once('exit', (code, signal) => {
      failure ??= `exited early (code=${code}, signal=${signal})`;
    });
    proc.once('error', (e: NodeJS.ErrnoException) => {
      failure ??= `spawn error: ${e.message}`;
      if (e.code === 'ENOENT') unavailable = true;
    });

    const deadline = Date.now() + XVFB_READY_TIMEOUT_MS;
    let ready = false;
    while (Date.now() < deadline) {
      if (failure) break;
      if (exists(`/tmp/.X11-unix/X${n}`)) {
        ready = true;
        break;
      }
      await sleep(XVFB_POLL_MS);
    }
    if (ready && !failure) {
      log(`Xvfb ready on ${display}`);
      return { proc, display };
    }

    lastReason = failure ?? `not ready within ${XVFB_READY_TIMEOUT_MS}ms`;
    warn(
      `Xvfb attempt on ${display} failed: ${lastReason}${stderrTail ? `; stderr: ${stderrTail.trim()}` : ''}`,
    );
    try {
      proc.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    if (unavailable) return { proc: null, display: null, reason: lastReason };
  }
  return { proc: null, display: null, reason: lastReason };
}
