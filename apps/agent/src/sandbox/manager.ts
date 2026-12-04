import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import { resolve } from 'node:path';
import { hostname as osHostname } from 'node:os';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { ServiceId } from '@pmh/core';
import { DEFAULT_BROWSER_DRIVER, loadChromium } from '../drivers/browserDriver.js';
import { verifyAuthAfter } from './authCheck.js';
import { BrowserSandbox } from './browserSandbox.js';
import { buildSessionStartRecord, diagLog } from './diagLog.js';
import { detectEgressIp, didEgressChange, type DetectEgressOptions } from './egress.js';
import {
  isEnvironmentConfigured,
  isUsableRegion,
  readBrowserEnvironmentDetailed,
  REGION_UNRESOLVED,
  type ProxySettings,
  type ResolveEgressRegion,
  type WorkspaceEnvironmentConfig,
} from './environment.js';
import {
  assertNotRoot,
  buildLaunchOptions,
  buildSpawnArgs,
  buildXvfbArgs,
  readChromeVersion,
  readPlaywrightVersion,
  readSpawnArgs,
  UNAVAILABLE,
} from './launchConfig.js';
import {
  findSystemChrome,
  pickFreePort,
  readProcessArgs,
  spawnChrome,
  terminateChrome,
  type SpawnedChrome,
} from './chromeProcess.js';
import { redactLaunchArgs, redactText } from './redactor.js';
import { isPidAlive, LockHeldError, ProfileLockRegistry, type ProfileLockHandle } from './profileLock.js';
import type { SandboxSnapshot, WorkspaceId } from './types.js';

/** Chrome must be up (or have failed) within this time (Req 10.5). */
export const LAUNCH_TIMEOUT_MS = 30_000;
/** After Browser.close, how long Chrome may take to exit before it is killed. */
const CHROME_CLOSE_GRACE_MS = 3000;

/** Profile locks shared by every SandboxManager in this process. */
const sharedProfileLocks = new ProfileLockRegistry();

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
function defaultEgressFetch(): typeof fetch | null {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return null;
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
}

/** Why an Egress check ran (Req 7.2). */
export type EgressTrigger = 'launch' | 'reconnect' | 'restore';

/** UI message when the Egress_IP could not be determined (Req 7.3). */
export const EGRESS_UNKNOWN_MESSAGE = 'Egress IP unknown: the network exit of this browser session could not be determined.';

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
  | { kind: 'xvfb'; display: string }
  | { kind: 'headless'; reason: string };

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
/** How long the session-start record waits for the Egress_IP (Req 14.2). */
const SESSION_START_EGRESS_WAIT_MS = 10_000;
const STDERR_TAIL_CHARS = 1000;

const log = (msg: string) => console.log(`[sandbox] ${msg}`);
const warn = (msg: string) => console.warn(`[sandbox] ${msg}`);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Effective user name of this process (inherited by Chrome). */
function effectiveUser(): string {
  try {
    return userInfo().username || process.env.USER || 'unknown';
  } catch {
    return process.env.USER ?? 'unknown';
  }
}

/** Version of an installed driver package, or `unknown`. */
function readPackageVersion(name: string): string {
  try {
    const req = createRequire(import.meta.url);
    const v = (req(`${name}/package.json`) as { version?: unknown }).version;
    return typeof v === 'string' && v ? v : 'unknown';
  } catch {
    return 'unknown';
  }
}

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
  warn(`stopping orphan Chrome pid ${pid} of workspace "${workspaceId}" (left by a previous Agent run)`);
  diagLog({ event: 'orphan-chrome-stopped', sessionId: workspaceId, workspaceId, pid });
  const alive = () => isPidAlive(osHostname(), pid!);
  for (const [sig, waitMs] of [['SIGTERM', 3000], ['SIGKILL', 2000]] as const) {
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    warn(`Xvfb attempt on ${display} failed: ${lastReason}${stderrTail ? `; stderr: ${stderrTail.trim()}` : ''}`);
    try {
      proc.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    if (unavailable) return { proc: null, display: null, reason: lastReason };
  }
  return { proc: null, display: null, reason: lastReason };
}

/**
 * Owns the per-Workspace sandboxes. Each Workspace (one person) launches its own
 * persistent Chrome profile (Playwright launchPersistentContext) under
 * <dataDir>/profiles/<workspaceId>; all of them share one private Xvfb display.
 * The profile address depends only on the Workspace identifier, never on which
 * pipeline node uses it. Workspace profiles are always persistent contexts:
 * `browser.newContext()` (an in-memory context) is never used for them.
 *
 * Display selection order: a private Xvfb virtual display first (the documented
 * headed session, isolated from the user's own display), then headless if Xvfb
 * is unavailable. The user's real display (DISPLAY, WAYLAND_DISPLAY) is never
 * used, and AGENT_HEADED does not affect the choice. The browser is launched
 * with Playwright's defaults: no user-agent, fingerprint or automation-flag
 * overrides in either mode. The live view is streamed to the app via CDP
 * regardless.
 *
 * Isolation guarantee: at most ONE sandbox (one profile dir, one Chrome process)
 * per node key, so sessions never share cookies/credentials (design §2).
 */
export class SandboxManager {
  /** In-flight launches, keyed by Workspace identifier. */
  private readonly opening = new Map<WorkspaceId, Promise<BrowserSandbox>>();
  /** Live sandboxes: exactly one per Workspace identifier (Req 1.10). */
  private readonly sandboxes = new Map<WorkspaceId, BrowserSandbox>();
  private xvfb: ChildProcess | null = null;
  private selection: Promise<DisplaySelection> | null = null;
  private selectedMode: DisplayMode | null = null;
  private warnedRealDisplay = false;
  private readonly profileLocks: ProfileLockRegistry;
  /** Profile_Locks held by this manager's live browsers, by lock key. */
  private readonly locks = new Map<string, ProfileLockHandle>();
  /** Workspaces that had a live sandbox earlier in this process. */
  private readonly hadSession = new Set<string>();
  private readonly sessionListeners = new Set<(e: SandboxSessionEvent) => void>();
  /** fetch for the Egress check, or null when the check is disabled. */
  private readonly egressFetch: typeof fetch | null;
  /** Last recorded Egress_IP per Workspace (Req 7.5). */
  private readonly lastEgressIp = new Map<string, string>();
  /** Egress_Policy per Workspace, fixed on first use (Req 7.1, 7.6). */
  private readonly egressPolicies = new Map<string, ProxySettings | null>();
  /** Egress checks still running (awaited by `settleBackgroundChecks`). */
  private readonly backgroundChecks = new Set<Promise<void>>();
  /** Chrome processes spawned by this manager, by their default context. */
  private readonly spawned = new WeakMap<BrowserContext, SpawnedChrome>();

  constructor(private readonly opts: SandboxManagerOptions) {
    this.profileLocks = opts.profileLocks ?? sharedProfileLocks;
    this.egressFetch = opts.egressFetch === undefined ? defaultEgressFetch() : opts.egressFetch;
  }

  /** Run a best-effort background task; it never rejects or blocks the caller. */
  private background(task: () => Promise<void>): void {
    const p = task().catch((e) => warn(`background check failed: ${errMsg(e)}`));
    this.backgroundChecks.add(p);
    void p.finally(() => this.backgroundChecks.delete(p));
  }

  /** Wait for in-flight Egress/environment checks (used by tests and dispose). */
  async settleBackgroundChecks(): Promise<void> {
    while (this.backgroundChecks.size) await Promise.allSettled([...this.backgroundChecks]);
  }

  /**
   * The Workspace's Egress_Policy: read once and then reused for every launch
   * and Restore, so it never changes during the Workspace's sessions (Req 7.1).
   */
  private egressPolicy(workspaceId: string): ProxySettings | null {
    if (this.egressPolicies.has(workspaceId)) return this.egressPolicies.get(workspaceId) ?? null;
    const proxy = this.opts.proxyForWorkspace ? this.opts.proxyForWorkspace(workspaceId) : null;
    this.egressPolicies.set(workspaceId, proxy ?? null);
    return proxy ?? null;
  }

  /** The Workspace's recorded Egress_IP, if a check succeeded. */
  egressIp(workspaceId: string): string | null {
    return this.lastEgressIp.get(workspaceId) ?? null;
  }

  /**
   * Record an Egress check result (Req 7.2, 7.3, 7.5): log it with the
   * Workspace id, notify the UI if it is unknown or changed. Never throws.
   */
  private recordEgress(workspaceId: string, ip: string | null, trigger: EgressTrigger, checkedAt: string): void {
    if (ip === null) {
      warn(`egress IP unknown for workspace "${workspaceId}" (${trigger})`);
      diagLog({ event: 'egress-unknown', level: 'warn', sessionId: workspaceId, workspaceId, trigger, checkedAt });
      this.emitSessionEvent({ kind: 'egress-unknown', workspaceId, message: EGRESS_UNKNOWN_MESSAGE });
      return;
    }
    const previous = this.lastEgressIp.get(workspaceId);
    this.lastEgressIp.set(workspaceId, ip);
    diagLog({ event: 'egress', sessionId: workspaceId, workspaceId, egressIp: ip, trigger, checkedAt });
    if (didEgressChange(previous, ip)) {
      warn(`egress IP of workspace "${workspaceId}" changed: ${previous} -> ${ip}`);
      diagLog({
        event: 'egress-changed',
        level: 'warn',
        sessionId: workspaceId,
        workspaceId,
        previousEgressIp: previous ?? null,
        egressIp: ip,
        trigger,
      });
      this.emitSessionEvent({ kind: 'egress-changed', workspaceId, previousIp: previous!, ip });
    }
  }

  /**
   * Fire-and-forget Egress check; skipped (returns null) when no fetch is
   * configured. The returned promise resolves to the IP (or null) and never rejects.
   */
  private checkEgressInBackground(workspaceId: string, trigger: EgressTrigger): Promise<string | null> | null {
    const fetchImpl = this.egressFetch;
    if (!fetchImpl) return null;
    const check = detectEgressIp(fetchImpl, this.opts.egressOptions)
      .then((res) => {
        this.recordEgress(workspaceId, res.ip, trigger, res.checkedAt);
        return res.ip;
      })
      .catch((e) => {
        warn(`egress check failed for workspace "${workspaceId}": ${errMsg(e)}`);
        return null;
      });
    this.background(async () => {
      await check;
    });
    return check;
  }

  /**
   * Locale/timezone overrides for a launch (Req 8.1-8.4, 8.6). Returns `{}`
   * when the Workspace configures none. Otherwise resolves the Egress_IP
   * region and returns its locale/timezone, or throws REGION_UNRESOLVED.
   * The Egress_IP found here is recorded as the launch check result.
   */
  private async environmentOverrides(
    workspaceId: string,
    trigger: EgressTrigger,
  ): Promise<{ overrides: { locale?: string; timezoneId?: string }; egressChecked: boolean }> {
    const cfg = this.opts.environmentForWorkspace?.(workspaceId) ?? null;
    if (!isEnvironmentConfigured(cfg)) return { overrides: {}, egressChecked: false };
    // Note: this check uses `egressFetch`, not the browser. With a proxy the
    // caller must inject a fetch that goes through the same proxy.
    let ip: string | null = null;
    let egressChecked = false;
    if (this.egressFetch) {
      const res = await detectEgressIp(this.egressFetch, this.opts.egressOptions);
      this.recordEgress(workspaceId, res.ip, trigger, res.checkedAt);
      ip = res.ip;
      egressChecked = true;
    }
    let region = null;
    if (ip && this.opts.resolveEgressRegion) {
      try {
        region = await this.opts.resolveEgressRegion(ip);
      } catch (e) {
        warn(`egress region lookup failed for workspace "${workspaceId}": ${errMsg(e)}`);
      }
    }
    if (!isUsableRegion(region)) throw new Error(REGION_UNRESOLVED);
    diagLog({
      event: 'environment-region',
      sessionId: workspaceId,
      workspaceId,
      egressIp: ip,
      country: region.country,
      locale: region.locale,
      timezoneId: region.timezoneId,
    });
    const overrides: { locale?: string; timezoneId?: string } = {};
    if (cfg!.locale !== undefined) overrides.locale = region.locale;
    if (cfg!.timezoneId !== undefined) overrides.timezoneId = region.timezoneId;
    return { overrides, egressChecked };
  }

  /** Log what the running browser reports about itself, ≤ 5 s after ready (Req 8.5). */
  private logBrowserEnvironment(workspaceId: string, sandbox: BrowserSandbox): void {
    const page = sandbox.getPage();
    if (!page || typeof (page as Partial<Page>).evaluate !== 'function') return;
    this.background(async () => {
      const { env, error, attempts } = await readBrowserEnvironmentDetailed(page, 5000);
      if (!env) {
        warn(`browser environment of workspace "${workspaceId}" unavailable: ${error ?? 'unknown'}`);
        diagLog({
          event: 'browser-environment',
          sessionId: workspaceId,
          workspaceId,
          status: UNAVAILABLE,
          error: error ?? 'unknown',
          attempts,
        });
        return;
      }
      diagLog({
        event: 'browser-environment',
        sessionId: workspaceId,
        workspaceId,
        url: env.url ?? UNAVAILABLE,
        webdriver: typeof env.webdriver === 'boolean' ? env.webdriver : UNAVAILABLE,
        screen: env.screen ?? UNAVAILABLE,
        outer: env.outer ?? UNAVAILABLE,
        userAgent: env.userAgent,
        clientHints: JSON.stringify(env.clientHints),
        platform: env.platform,
        webglVendor: env.webglVendor,
        webglRenderer: env.webglRenderer,
        viewport: env.viewport,
        locale: env.locale,
        languages: env.languages,
        timezone: env.timezone,
      });
    });
  }

  /** Release the Profile_Lock for `key` if this manager holds it (idempotent). */
  private async releaseLock(key: string): Promise<void> {
    const lock = this.locks.get(key);
    if (!lock) return;
    this.locks.delete(key);
    await lock.release().catch(() => undefined);
  }

  /** The selected display mode (null until the browser has been launched). */
  get displayMode(): DisplayMode | null {
    return this.selectedMode;
  }

  /**
   * Choose how the sandbox browser is displayed. Order: private Xvfb, then
   * headless. The user's real display (DISPLAY/WAYLAND_DISPLAY) is never used.
   * The result is cached until the Xvfb process we started exits.
   */
  private selectDisplay(): Promise<DisplaySelection> {
    if (this.selection) return this.selection;
    const p = this.doSelectDisplay();
    this.selection = p;
    p.catch(() => {
      if (this.selection === p) this.selection = null;
    });
    return p;
  }

  private async doSelectDisplay(): Promise<DisplaySelection> {
    if (process.env.AGENT_USE_REAL_DISPLAY !== undefined && !this.warnedRealDisplay) {
      this.warnedRealDisplay = true;
      console.warn('⚠️  AGENT_USE_REAL_DISPLAY is no longer supported and is ignored');
    }
    const inherited = ['DISPLAY', 'WAYLAND_DISPLAY'].filter((k) => process.env[k]);
    if (inherited.length) log(`ignoring inherited ${inherited.join(', ')} (never used by the sandbox)`);
    log(`AGENT_HEADED=${this.opts.headed} (does not affect display selection)`);

    if (this.opts.disableXvfb) {
      const reason = 'Xvfb disabled by disableXvfb option';
      log(`selected mode=headless reason=${reason}`);
      return { kind: 'headless', reason };
    }

    const res = await startXvfb();
    if (res.proc && res.display) {
      const proc = res.proc;
      this.xvfb = proc;
      const display = res.display;
      proc.once('exit', (code, signal) => {
        warn(`Xvfb on ${display} exited (code=${code}, signal=${signal})`);
        if (this.xvfb === proc) {
          this.xvfb = null;
          this.selection = null;
          this.selectedMode = null;
        }
      });
      log(`selected mode=xvfb display=${display}`);
      return { kind: 'xvfb', display };
    }
    const reason = res.reason ?? 'Xvfb unavailable';
    warn(`Xvfb unavailable (${reason}); falling back to headless`);
    log(`selected mode=headless reason=${reason}`);
    return { kind: 'headless', reason };
  }

  /** Display + launch settings shared by every node's Chrome process. */
  private async launchSettings(): Promise<{ sel: DisplaySelection; xvfbMode: boolean }> {
    const sel = await this.selectDisplay();
    this.selectedMode = sel.kind;
    return { sel, xvfbMode: sel.kind === 'xvfb' };
  }

  /** The configured driver's `chromium` (static import for the default driver). */
  private async chromiumLauncher(): Promise<typeof chromium> {
    const name = this.opts.driver ?? DEFAULT_BROWSER_DRIVER;
    if (name === DEFAULT_BROWSER_DRIVER) return chromium;
    return loadChromium(name);
  }

  /**
   * Launch one persistent Chrome profile (its own Chrome process) on the shared
   * private Xvfb display (or headless). Order (Req 1.5, 10.3, 10.4): refuse
   * root, take the Profile_Lock, then launch with the Control_Config options
   * from launchConfig (channel 'chrome' unless a browserPath or a test flag is
   * set, chromiumSandbox: true, viewport: null, closed set of Launch_Args).
   *
   * Headless mode passes `headless: true` (Xvfb mode passes false). Chrome also
   * runs headless with `headless: false` plus `--headless=new`, but Playwright
   * then skips its own headless handling and the display-selection contract
   * (manager.bug.test.ts) expects `headless: true` for the fallback.
   *
   * A failed launch releases the lock and is never retried with the sandbox
   * disabled (Req 1.8, 10.5). The lock is released when the context closes,
   * which Playwright also reports when the Chrome process dies (Req 1.9).
   * `lockKey` is the Workspace identifier, or a transient reader's profileKey.
   */
  private async launchProfile(lockKey: string, workspace?: { trigger: EgressTrigger }): Promise<BrowserContext> {
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    const user = effectiveUser();
    const driver = this.opts.driver ?? DEFAULT_BROWSER_DRIVER;
    const fail = (reason: string): Error => {
      diagLog({ event: 'launch-failed', sessionId: lockKey, workspaceId: lockKey, reason, uid: uid ?? UNAVAILABLE, user });
      return new Error(reason);
    };

    try {
      assertNotRoot(uid, user);
    } catch (e) {
      throw fail(`Cannot start sandbox browser for workspace "${lockKey}": ${errMsg(e)}`);
    }

    // Workspace launches only: Egress_Policy (proxy) and the locale/timezone
    // of the Egress_IP country. Both are settled before Chrome starts, so a
    // refusal leaves the profile and the Workspace configuration untouched.
    let proxy: ProxySettings | null = null;
    let envOverrides: { locale?: string; timezoneId?: string } = {};
    let egressChecked = false;
    if (workspace) {
      try {
        proxy = this.egressPolicy(lockKey);
      } catch (e) {
        const message = `Cannot apply proxy for workspace "${lockKey}": ${errMsg(e)}`;
        this.emitSessionEvent({ kind: 'proxy-failed', workspaceId: lockKey, message });
        throw fail(message);
      }
      try {
        ({ overrides: envOverrides, egressChecked } = await this.environmentOverrides(lockKey, workspace.trigger));
      } catch (e) {
        const message = `Cannot start sandbox browser for workspace "${lockKey}": ${errMsg(e)}`;
        this.emitSessionEvent({ kind: 'region-unresolved', workspaceId: lockKey, message });
        throw fail(message);
      }
    }

    const { sel, xvfbMode } = await this.launchSettings();
    let launcher: typeof chromium;
    try {
      launcher = await this.chromiumLauncher();
    } catch (e) {
      throw fail(`Cannot start sandbox browser for workspace "${lockKey}": ${errMsg(e)}`);
    }

    const userDataDir = this.profileDir(lockKey);
    let lock: ProfileLockHandle;
    try {
      lock = await this.profileLocks.acquire(lockKey, userDataDir);
    } catch (e) {
      if (e instanceof LockHeldError) {
        fail(e.message);
        throw e;
      }
      throw fail(`Cannot lock profile for workspace "${lockKey}": ${errMsg(e)}`);
    }
    this.locks.set(lockKey, lock);
    const releaseLock = () => {
      if (this.locks.get(lockKey) === lock) this.locks.delete(lockKey);
      void lock.release().catch(() => undefined);
    };

    const failLaunch = (e: unknown): Error => {
      const msg = errMsg(e);
      const cause = /sandbox/i.test(msg) ? `Chrome sandbox failed to start (${msg})` : msg;
      const where = xvfbMode
        ? `display ${sel.kind === 'xvfb' ? sel.display : ''}`
        : `Xvfb unavailable (${sel.kind === 'headless' ? sel.reason : ''}), headless launch`;
      const message = `Cannot start sandbox browser for workspace "${lockKey}" (${where})${proxy ? ' with proxy' : ''}: ${cause}`;
      // No Chrome came up, so no request was made without the proxy (Req 7.7).
      if (proxy) this.emitSessionEvent({ kind: 'proxy-failed', workspaceId: lockKey, message });
      return fail(message);
    };

    const executable = this.resolveChromeExecutable();
    if (executable) {
      let launched: { ctx: BrowserContext; chrome: SpawnedChrome; browser: Browser };
      try {
        launched = await this.spawnAndConnect(launcher, {
          lockKey,
          userDataDir,
          executable,
          sel,
          proxy,
          envOverrides,
          driver,
        });
      } catch (e) {
        releaseLock();
        throw failLaunch(e);
      }
      return this.finishLaunch(launched.ctx, lockKey, userDataDir, driver, uid, user, workspace, egressChecked, releaseLock, {
        chrome: launched.chrome,
        browser: launched.browser,
      });
    }

    let context: BrowserContext | null = null;
    try {
      mkdirSync(userDataDir, { recursive: true });
      clearStaleProfileLocks(userDataDir);

      // Fallback only when no real Chrome executable exists (e.g. tests with
      // bundled Chromium): Playwright launches it with its own default flags.
      const useChannel = !this.opts.browserPath && !this.opts.allowBundledChromium && !this.opts.disableXvfb;
      const base = buildLaunchOptions(sel.kind, { allowBundledChromium: !useChannel });
      const launchOpts: Parameters<typeof chromium.launchPersistentContext>[1] = {
        ...base,
        headless: !xvfbMode,
        ...(this.opts.browserPath ? { executablePath: this.opts.browserPath } : {}),
        env: buildBrowserEnv(sel.kind === 'xvfb' ? sel.display : undefined) as Record<string, string>,
        timeout: LAUNCH_TIMEOUT_MS,
        // Set only when configured (Req 7.6, 8.4); otherwise Chrome's own values.
        ...(proxy ? { proxy } : {}),
        ...envOverrides,
      };
      log(
        `launching profile ${lockKey}: driver=${driver} channel=${launchOpts.channel ?? '(none)'} executablePath=${this.opts.browserPath ?? '(default)'} headless=${launchOpts.headless} chromiumSandbox=${launchOpts.chromiumSandbox} userDataDir=${userDataDir} proxy=${proxy ? 'configured' : 'none'} locale=${envOverrides.locale ?? '(native)'} timezone=${envOverrides.timezoneId ?? '(native)'} args=${base.args.join(' ')}`,
      );
      context = await launcher.launchPersistentContext(userDataDir, launchOpts);
    } catch (e) {
      throw failLaunch(e);
    } finally {
      if (!context) releaseLock();
    }

    const ctx = context;
    const onExit = () => {
      releaseLock();
      if (this.sandboxes.get(lockKey)?.getContext() === ctx) this.sandboxes.delete(lockKey);
    };
    if (typeof ctx.on === 'function') ctx.on('close', onExit);
    // Also release right after an explicit close() returns, in case the
    // 'close' event is not delivered (e.g. the connection already broke).
    const origClose = ctx.close.bind(ctx);
    ctx.close = async (...a: Parameters<BrowserContext['close']>) => {
      try {
        return await origClose(...a);
      } finally {
        onExit();
      }
    };
    // Playwright exposes no browser process for persistent contexts; it emits
    // 'close' when the Chrome process exits (crash/SIGKILL included, measured
    // at ~40 ms), well inside the 5 s budget of Req 1.9.
    return this.finishLaunch(ctx, lockKey, userDataDir, driver, uid, user, workspace, egressChecked, releaseLock, null);
  }

  /**
   * Chrome executable for the spawn path: `browserPath`, else the system
   * Google Chrome. Null (→ Playwright fallback) only when `allowBundledChromium`
   * is set without a browserPath, or no Chrome is installed.
   */
  private resolveChromeExecutable(): string | null {
    if (this.opts.browserPath) return this.opts.browserPath;
    if (this.opts.allowBundledChromium) return null;
    return findSystemChrome();
  }

  /**
   * Spawn Chrome with only the Agent's Launch_Args and attach over CDP
   * (Req 4.1-4.4). Within LAUNCH_TIMEOUT_MS overall; any failure kills the
   * process (and waits for its exit) before rethrowing, so the caller can
   * release the Profile_Lock on a free profile.
   */
  private async spawnAndConnect(
    launcher: typeof chromium,
    p: {
      lockKey: string;
      userDataDir: string;
      executable: string;
      sel: DisplaySelection;
      proxy: ProxySettings | null;
      envOverrides: { locale?: string; timezoneId?: string };
      driver: string;
    },
  ): Promise<{ ctx: BrowserContext; chrome: SpawnedChrome; browser: Browser }> {
    const started = Date.now();
    const remaining = () => Math.max(1, LAUNCH_TIMEOUT_MS - (Date.now() - started));
    if (p.proxy && (p.proxy.username || p.proxy.password)) {
      // Chrome flags cannot carry proxy credentials, and answering auth
      // challenges would need request interception (Req 9.2). Refuse (Req 7.7).
      throw new Error('proxy credentials are not supported for the sandbox Chrome');
    }
    mkdirSync(p.userDataDir, { recursive: true });
    await killOrphanChrome(p.lockKey, p.userDataDir);
    clearStaleProfileLocks(p.userDataDir);

    const debugPort = await pickFreePort();
    const args = buildSpawnArgs(p.sel.kind, {
      userDataDir: p.userDataDir,
      debugPort,
      proxy: p.proxy ? { server: p.proxy.server, ...(p.proxy.bypass ? { bypass: p.proxy.bypass } : {}) } : null,
      lang: p.envOverrides.locale ?? null,
    });
    const env = buildBrowserEnv(p.sel.kind === 'xvfb' ? p.sel.display : undefined);
    // Set only when configured (Req 8.4); otherwise Chrome's own values.
    // Chrome on Linux takes its UI/Accept-Language from LANGUAGE (measured:
    // --lang alone has no effect there), the timezone from TZ.
    if (p.envOverrides.locale) env.LANGUAGE = p.envOverrides.locale;
    if (p.envOverrides.timezoneId) env.TZ = p.envOverrides.timezoneId;
    const shownArgs = redactLaunchArgs(args);
    log(
      `launching profile ${p.lockKey}: driver=${p.driver} spawn=${p.executable} headless=${p.sel.kind === 'headless'} chromiumSandbox=true userDataDir=${p.userDataDir} proxy=${p.proxy ? 'configured' : 'none'} locale=${p.envOverrides.locale ?? '(native)'} timezone=${p.envOverrides.timezoneId ?? '(native)'} args=${shownArgs.ok ? shownArgs.value.join(' ') : '[redaction failed]'}`,
    );

    const chrome = await spawnChrome({ executable: p.executable, args, env, timeoutMs: remaining() });
    try {
      const browser: Browser = await launcher.connectOverCDP(chrome.wsEndpoint, { timeout: remaining() });
      const ctx = browser.contexts()[0];
      if (!ctx) {
        await browser.close().catch(() => undefined);
        throw new Error('Chrome exposes no default browser context');
      }
      log(`profile ${p.lockKey}: Chrome pid=${chrome.pid ?? 'unknown'} attached over CDP (${redactText(chrome.wsEndpoint).value})`);
      return { ctx, chrome, browser };
    } catch (e) {
      await terminateChrome(chrome, 0);
      throw e;
    }
  }

  /**
   * Shared tail of a successful launch: lifecycle wiring for a spawned Chrome
   * (lock release on process exit, close → terminate), route watch, Egress
   * check and the session-start record.
   */
  private finishLaunch(
    ctx: BrowserContext,
    lockKey: string,
    userDataDir: string,
    driver: string,
    uid: number | undefined,
    user: string,
    workspace: { trigger: EgressTrigger } | undefined,
    egressChecked: boolean,
    releaseLock: () => void,
    spawned: { chrome: SpawnedChrome; browser: Browser } | null,
  ): BrowserContext {
    if (spawned) this.wireSpawnedChrome(ctx, spawned.browser, spawned.chrome, lockKey, releaseLock);

    this.watchRoutes(ctx, lockKey);
    // Egress_IP for the session (Req 7.2): asynchronous, never delays the launch.
    const check = workspace && !egressChecked ? this.checkEgressInBackground(lockKey, workspace.trigger) : null;
    if (!check) {
      const ip = workspace && egressChecked ? this.egressIp(lockKey) : null;
      this.logSessionStart(ctx, lockKey, userDataDir, driver, uid, user, ip);
    } else {
      // Session-start record carries the Egress_IP, or `unavailable` when it
      // is not known within 10 s (Req 14.1, 14.2). The session keeps running.
      this.background(async () => {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<null>((r) => {
          timer = setTimeout(() => r(null), SESSION_START_EGRESS_WAIT_MS);
        });
        const ip = await Promise.race([check, timeout]);
        if (timer) clearTimeout(timer);
        this.logSessionStart(ctx, lockKey, userDataDir, driver, uid, user, ip);
      });
    }
    return ctx;
  }

  /**
   * Lifecycle of a Chrome spawned by the Agent (Req 1.9):
   * - process exit (crash, kill, normal) → release the lock, drop the sandbox;
   * - CDP 'disconnected' while the process lives → drop the sandbox and stop
   *   the process (a Chrome nobody controls must not keep the profile); the
   *   lock is released on its exit;
   * - `ctx.close()` → Browser.close over CDP (graceful: cookies are flushed),
   *   then SIGTERM/SIGKILL if the process is still alive after a grace period.
   */
  private wireSpawnedChrome(
    ctx: BrowserContext,
    browser: Browser,
    chrome: SpawnedChrome,
    lockKey: string,
    releaseLock: () => void,
  ): void {
    this.spawned.set(ctx, chrome);
    const drop = () => {
      if (this.sandboxes.get(lockKey)?.getContext() === ctx) this.sandboxes.delete(lockKey);
    };
    void chrome.exited.then((e) => {
      log(`Chrome of profile ${lockKey} (pid ${chrome.pid ?? 'unknown'}) exited (code=${e.code}, signal=${e.signal})`);
      drop();
      releaseLock();
    });
    const lost = () => {
      drop();
      if (!chrome.hasExited()) void terminateChrome(chrome, CHROME_CLOSE_GRACE_MS);
    };
    browser.on('disconnected', lost);
    // The default context reports 'close' when the connection goes away.
    if (typeof ctx.on === 'function') ctx.on('close', lost);

    let closing: Promise<void> | null = null;
    ctx.close = () => {
      closing ??= (async () => {
        if (!chrome.hasExited()) {
          try {
            const s = await browser.newBrowserCDPSession();
            await s.send('Browser.close');
          } catch {
            /* connection already gone: fall through to the kill */
          }
          await terminateChrome(chrome, CHROME_CLOSE_GRACE_MS);
        }
        drop();
        releaseLock();
      })();
      return closing;
    };
  }

  /** Real process Launch_Args (with the executable) of a spawned Chrome, or null. */
  private spawnedLaunchArgs(ctx: BrowserContext | null): { pid: number | null; args: string[] } | null {
    const chrome = ctx ? this.spawned.get(ctx) : undefined;
    if (!chrome) return null;
    const real = chrome.pid !== null && !chrome.hasExited() ? readProcessArgs(chrome.pid) : null;
    return { pid: chrome.pid, args: real ?? [chrome.proc.spawnfile, ...chrome.args] };
  }

  /** Session-start record (Req 4.6-4.8, 10.6, 14.1) and the 0-routes entry (Req 9.6). */
  private logSessionStart(
    ctx: BrowserContext,
    workspaceId: string,
    userDataDir: string,
    driver: string,
    uid: number | undefined,
    user: string,
    egressIp: string | null = null,
  ): void {
    let spawn = readSpawnArgs(ctx);
    let pid: number | null = null;
    const own = this.spawnedLaunchArgs(ctx);
    if (own) {
      spawn = { value: own.args };
      pid = own.pid;
    } else if (spawn.value === UNAVAILABLE) {
      const proc = readChromeProcess(userDataDir);
      if (proc) {
        spawn = { value: proc.args };
        pid = proc.pid;
      }
    }
    const chrome = readChromeVersion(ctx);
    const pw = readPlaywrightVersion();
    const driverVersion = driver === DEFAULT_BROWSER_DRIVER ? pw.value : readPackageVersion(driver);
    for (const item of [spawn, chrome, pw]) if (item.error) warn(item.error);
    const args = spawn.value === UNAVAILABLE ? null : spawn.value;
    // One record: workspace, pid, profile, versions, driver, Launch_Args, plus
    // sandbox status and effective user/UID (Req 10.6). Egress_IP is
    // `unavailable` when unknown (Req 14.2); the Egress check also writes its
    // own 'egress' entry with the same workspaceId (Req 7.2).
    diagLog({
      ...buildSessionStartRecord({
        workspaceId,
        pid,
        profilePath: userDataDir,
        chromeVersion: chrome.value,
        playwrightVersion: pw.value,
        driver,
        launchArgs: args,
        egressIp,
      }),
      driverVersion,
      // Read from the real process args: the sandbox is off only with --no-sandbox.
      chromiumSandbox: args ? (args.includes('--no-sandbox') ? 'disabled' : 'enabled') : 'enabled (configured; process args unavailable)',
      uid: uid ?? UNAVAILABLE,
      user,
    });
    diagLog({ event: 'interception-routes', sessionId: workspaceId, workspaceId, registeredRoutes: 0 });
  }

  /** Warn whenever a request interception route is registered after launch (Req 9.7). */
  private watchRoutes(ctx: BrowserContext, workspaceId: string): void {
    const wrap = (target: object, scope: 'context' | 'page') => {
      for (const method of ['route', 'routeFromHAR', 'routeWebSocket'] as const) {
        const t = target as Record<string, unknown>;
        const orig = t[method];
        if (typeof orig !== 'function') continue;
        t[method] = function (this: unknown, ...a: unknown[]) {
          warn(`interception route registered in session of workspace "${workspaceId}" (${scope}.${method})`);
          diagLog({ event: 'interception-route-registered', level: 'warn', sessionId: workspaceId, workspaceId, scope, method });
          return (orig as (...x: unknown[]) => unknown).apply(this, a);
        };
      }
    };
    wrap(ctx, 'context');
    try {
      for (const p of ctx.pages()) wrap(p, 'page');
    } catch {
      /* no pages yet */
    }
    if (typeof ctx.on === 'function') ctx.on('page', (p: Page) => wrap(p, 'page'));
  }

  /**
   * The Workspace profile directory: <dataDir>/profiles/<workspaceId>. Derived
   * only from the Workspace identifier (Req 1.1, 4.2), so it is the same for
   * every pipeline node and every run of that Workspace.
   */
  profileDir(workspaceId: WorkspaceId): string {
    const safe = workspaceId.replace(/[^A-Za-z0-9._-]+/g, '_');
    // '', '.' and '..' would resolve to profiles/ itself or escape it. '@' never
    // appears in a sanitized id, so the prefix keeps the mapping injective.
    const name = safe === '' || safe === '.' || safe === '..' ? `@${safe}` : safe;
    return resolve(this.opts.dataDir, 'profiles', name);
  }

  /**
   * Get (or lazily create) the single sandbox for a Workspace. Each Workspace
   * owns its own persistent Chrome profile, so cookies never cross Workspaces.
   *
   * The key is the Workspace identifier. Callers not yet migrated still pass a
   * node/service key; it is treated as a workspaceId (one profile per key).
   */
  async getOrCreate(workspaceId: WorkspaceId | ServiceId, restoreFrom?: SandboxSnapshot): Promise<BrowserSandbox> {
    return (await this.reconnectOrRestore(workspaceId, restoreFrom)).sandbox;
  }

  /**
   * Subscribe to session lifecycle events (Reconnect / Restore) for the UI.
   * Returns an unsubscribe function. Listener errors are logged and ignored.
   */
  onSessionEvent(cb: (e: SandboxSessionEvent) => void): () => void {
    this.sessionListeners.add(cb);
    return () => {
      this.sessionListeners.delete(cb);
    };
  }

  private emitSessionEvent(e: SandboxSessionEvent): void {
    for (const cb of [...this.sessionListeners]) {
      try {
        cb(e);
      } catch (err) {
        warn(`session event listener failed: ${errMsg(err)}`);
      }
    }
  }

  /**
   * True when the sandbox's Chrome is still usable: its context is open, its
   * pages can be listed and, when a Browser object is exposed, it is connected.
   * The context 'close' handler already drops dead entries; this double-checks.
   */
  private isAlive(sb: BrowserSandbox): boolean {
    const ctx = sb.getContext();
    if (!ctx) return false;
    try {
      ctx.pages();
      const browser = typeof ctx.browser === 'function' ? ctx.browser() : null;
      if (browser && typeof browser.isConnected === 'function' && !browser.isConnected()) return false;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Attach to the Workspace's running Browser_Session, or start a new Chrome on
   * the same Workspace_Profile when there is none (Req 2.2, 2.7).
   *
   * - Live sandbox → `kind: 'reconnect'`, the same BrowserSandbox, no launch.
   * - Otherwise → `kind: 'restore'`: Profile_Lock + exactly one launch.
   *   Concurrent calls share the in-flight launch, so Chrome starts once.
   *
   * UI signal (Req 2.8): `restored` is emitted only when a previous session
   * existed, i.e. this Workspace had a live sandbox earlier in this process or
   * its profile directory already existed on disk before the launch. A
   * first-ever launch returns `kind: 'restore'` but sends no notification,
   * because there were no tabs to lose. Concurrent callers sharing one launch
   * produce a single `restored` event.
   *
   * On failure the error propagates; the new Chrome (if it came up) is closed
   * without writing profile metadata and the lock is released, so the
   * Workspace_Profile is not modified (Req 2.10).
   */
  async reconnectOrRestore(
    workspaceId: WorkspaceId | ServiceId,
    restoreFrom?: SandboxSnapshot,
  ): Promise<{ sandbox: BrowserSandbox; kind: SessionOpenKind }> {
    const existing = this.sandboxes.get(workspaceId);
    if (existing) {
      if (this.isAlive(existing)) {
        this.emitSessionEvent({ kind: 'reconnected', workspaceId });
        this.checkEgressInBackground(workspaceId, 'reconnect');
        this.verifyAuthInBackground('reconnect', workspaceId, existing);
        return { sandbox: existing, kind: 'reconnect' };
      }
      // Dead but not yet removed (e.g. 'close' not delivered): forget it.
      this.sandboxes.delete(workspaceId);
      await this.releaseLock(workspaceId);
    }
    const pending = this.opening.get(workspaceId);
    if (pending) return { sandbox: await pending, kind: 'restore' };

    const previous = this.hadSession.has(workspaceId) || existsSync(this.profileDir(workspaceId));
    const p = this.launchSandbox(workspaceId, previous ? 'restore' : 'launch', restoreFrom).then((sandbox) => {
      this.hadSession.add(workspaceId);
      if (previous) this.emitSessionEvent({ kind: 'restored', workspaceId, message: RESTORE_WARNING });
      if (previous) this.verifyAuthInBackground('restore', workspaceId, sandbox);
      return sandbox;
    });
    this.opening.set(workspaceId, p);
    try {
      return { sandbox: await p, kind: 'restore' };
    } finally {
      if (this.opening.get(workspaceId) === p) this.opening.delete(workspaceId);
    }
  }

  /** Auth check after Reconnect/Restore (Req 3.7-3.10); read-only, off the critical path. */
  private verifyAuthInBackground(kind: SessionOpenKind, workspaceId: string, sandbox: BrowserSandbox): void {
    this.background(async () => {
      await verifyAuthAfter(kind, sandbox, {
        workspaceId,
        launchArgs: () => {
          const ctx = sandbox.getContext();
          const own = this.spawnedLaunchArgs(ctx);
          if (own) return own.args;
          const r = ctx ? readSpawnArgs(ctx) : null;
          if (r && r.value !== UNAVAILABLE) return r.value as string[];
          // Persistent contexts expose no process: read it from /proc.
          return readChromeProcess(this.profileDir(workspaceId))?.args ?? null;
        },
        egressIp: () => this.egressIp(workspaceId),
      });
    });
  }

  /** Launch and open a new sandbox for a Workspace (lock taken in launchProfile). */
  private launchSandbox(
    workspaceId: WorkspaceId | ServiceId,
    trigger: EgressTrigger,
    restoreFrom?: SandboxSnapshot,
  ): Promise<BrowserSandbox> {
    return (async () => {
      await this.launchSettings();
      const sandbox = new BrowserSandbox(
        () => this.launchProfile(workspaceId, { trigger }),
        workspaceId,
        restoreFrom?.sessionId,
        this.selectedMode ?? undefined,
      );
      try {
        await sandbox.open(restoreFrom, { profileDir: this.profileDir(workspaceId), workspaceId });
      } catch (e) {
        // Chrome may be up while open() failed: stop it so the lock is freed.
        await sandbox.getContext()?.close().catch(() => undefined);
        await this.releaseLock(workspaceId);
        // Errors always name the Workspace (Req 10.5); launchProfile's already do.
        const msg = errMsg(e);
        if (msg.includes(`"${workspaceId}"`)) throw e;
        const message = `Cannot open sandbox browser for workspace "${workspaceId}": ${msg}`;
        diagLog({ event: 'launch-failed', sessionId: workspaceId, workspaceId, reason: message });
        throw new Error(message, { cause: e });
      }
      this.sandboxes.set(workspaceId, sandbox);
      this.logBrowserEnvironment(workspaceId, sandbox);
      return sandbox;
    })();
  }

  /**
   * Open a SHORT-LIVED sandbox with its own profile dir (e.g. the mailbox code
   * reader). It is not a Workspace: it uses its own `profileKey`, is not
   * registered in the Workspace map, and the caller must close() it.
   * The saved storageState is always applied (the profile may be stale).
   * It goes through the same launch guards; its Profile_Lock key is its own
   * `profileKey` and is released when its context closes.
   */
  async openTransient(profileKey: string, restoreFrom?: SandboxSnapshot): Promise<BrowserSandbox> {
    await this.launchSettings();
    const sandbox = new BrowserSandbox(
      () => this.launchProfile(profileKey),
      profileKey,
      undefined,
      this.selectedMode ?? undefined,
    );
    await sandbox.open(restoreFrom, { forceRestore: true });
    return sandbox;
  }

  has(workspaceId: WorkspaceId | ServiceId): boolean {
    return this.sandboxes.has(workspaceId);
  }

  /** The existing sandbox for a Workspace, if any (no creation). */
  get(workspaceId: WorkspaceId | ServiceId): BrowserSandbox | undefined {
    return this.sandboxes.get(workspaceId);
  }

  /** Close and forget one Workspace's sandbox. */
  async closeSandbox(workspaceId: WorkspaceId | ServiceId): Promise<void> {
    const sb = this.sandboxes.get(workspaceId);
    if (!sb) return;
    await sb.close();
    this.sandboxes.delete(workspaceId);
    // The context 'close' event normally released it already; this is idempotent.
    await this.releaseLock(workspaceId);
  }

  /** Tear everything down (closes the browser and any Xvfb we started). */
  async dispose(): Promise<void> {
    await Promise.allSettled([...this.opening.values()]);
    await this.settleBackgroundChecks();
    for (const sb of this.sandboxes.values()) await sb.close();
    this.sandboxes.clear();
    for (const key of [...this.locks.keys()]) await this.releaseLock(key);
    const xvfb = this.xvfb;
    this.xvfb = null;
    this.selection = null;
    this.selectedMode = null;
    if (xvfb) xvfb.kill('SIGTERM');
  }
}
