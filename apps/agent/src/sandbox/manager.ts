import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readlinkSync, unlinkSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { chromium, type BrowserContext } from 'patchright';
import type { ServiceId } from '@pmh/core';
import { BrowserSandbox } from './browserSandbox.js';
import type { SandboxSnapshot } from './types.js';
import { contextOptionsFor } from './stealth.js';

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
}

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
const STDERR_TAIL_CHARS = 1000;

const log = (msg: string) => console.log(`[sandbox] ${msg}`);
const warn = (msg: string) => console.warn(`[sandbox] ${msg}`);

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
    if (pid && m?.[1] === hostname()) {
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (e) {
        alive = (e as NodeJS.ErrnoException).code === 'EPERM';
      }
    }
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
      proc = spawnFn(bin, [display, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], {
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
 * Owns the per-node sandboxes. Each node launches its own persistent Chrome
 * profile (Patchright launchPersistentContext) under <dataDir>/profiles/<key>;
 * all of them share one private Xvfb display.
 *
 * Display selection order: a private Xvfb virtual display first (headed Chrome,
 * so sites see a real "Chrome/N" engine rather than "HeadlessChrome"), then
 * headless if Xvfb is unavailable. The user's real display (DISPLAY,
 * WAYLAND_DISPLAY) is never used, and AGENT_HEADED does not affect the choice.
 * WebGL SwiftShader strings are masked in both modes; the UA and platform
 * overrides apply to headless only (see stealth.ts). The live view is streamed
 * to the app via CDP regardless.
 *
 * Isolation guarantee: at most ONE sandbox (one profile dir, one Chrome process)
 * per node key, so sessions never share cookies/credentials (design §2).
 */
export class SandboxManager {
  private readonly opening = new Map<ServiceId, Promise<BrowserSandbox>>();
  private readonly sandboxes = new Map<ServiceId, BrowserSandbox>();
  private xvfb: ChildProcess | null = null;
  private selection: Promise<DisplaySelection> | null = null;
  private selectedMode: DisplayMode | null = null;
  private warnedRealDisplay = false;

  constructor(private readonly opts: SandboxManagerOptions) {}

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

  /**
   * Launch one persistent Chrome profile (its own Chrome process) on the shared
   * private Xvfb display (or headless). Patchright recommends a persistent,
   * headed, real-Chrome context with no custom UA / headers and no fixed
   * viewport; the window size is pinned with --window-size so screencast and
   * page analysis see a stable layout.
   */
  private async launchProfile(profileKey: string): Promise<BrowserContext> {
    const { sel, xvfbMode } = await this.launchSettings();
    const userDataDir = this.profileDir(profileKey);
    mkdirSync(userDataDir, { recursive: true });
    clearStaleProfileLocks(userDataDir);

    const args = [
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,800',
      '--window-position=0,0',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      xvfbMode ? '--ozone-platform=x11' : '--headless=new',
    ];
    const launchOpts: Parameters<typeof chromium.launchPersistentContext>[1] = {
      headless: !xvfbMode,
      ...(this.opts.browserPath ? { executablePath: this.opts.browserPath } : {}),
      env: buildBrowserEnv(sel.kind === 'xvfb' ? sel.display : undefined) as Record<string, string>,
      args,
      // Patchright recommends no fixed viewport: the window size is the layout.
      viewport: null,
      // Only the headless fallback leaks "HeadlessChrome"; headed Chrome keeps
      // its real UA (no override).
      ...(xvfbMode ? {} : contextOptionsFor('headless', this.headlessChromeVersion())),
    };
    log(
      `launching profile ${profileKey}: executablePath=${this.opts.browserPath ?? '(bundled)'} headless=${launchOpts.headless} userDataDir=${userDataDir} args=${args.join(' ')}`,
    );
    try {
      return await chromium.launchPersistentContext(userDataDir, launchOpts);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (xvfbMode) throw e;
      throw new Error(
        `Cannot start a sandbox browser: Xvfb unavailable (${sel.kind === 'headless' ? sel.reason : ''}) and headless launch failed (${msg})`,
      );
    }
  }

  /** Chrome version string for the headless UA fix (best effort). */
  private headlessChromeVersion(): string | undefined {
    if (!this.opts.browserPath) return undefined;
    try {
      const out = execFileSync(this.opts.browserPath, ['--version'], { timeout: 5000, encoding: 'utf8' });
      return /(\d+\.\d+\.\d+\.\d+)/.exec(out)?.[1];
    } catch {
      return undefined;
    }
  }

  /** The per-node profile directory: <dataDir>/profiles/<viewKey>. */
  profileDir(viewKey: string): string {
    return resolve(this.opts.dataDir, 'profiles', viewKey.replace(/[^A-Za-z0-9._-]+/g, '_'));
  }

  /**
   * Get (or lazily create) the single sandbox for a node. Each node owns its
   * own persistent Chrome profile, so cookies never cross nodes.
   */
  async getOrCreate(service: ServiceId, restoreFrom?: SandboxSnapshot): Promise<BrowserSandbox> {
    const existing = this.sandboxes.get(service);
    if (existing) return existing;
    const pending = this.opening.get(service);
    if (pending) return pending;

    const p = (async () => {
      await this.launchSettings();
      const sandbox = new BrowserSandbox(
        () => this.launchProfile(service),
        service,
        restoreFrom?.sessionId,
        this.selectedMode ?? undefined,
      );
      await sandbox.open(restoreFrom);
      this.sandboxes.set(service, sandbox);
      return sandbox;
    })();
    this.opening.set(service, p);
    try {
      return await p;
    } finally {
      this.opening.delete(service);
    }
  }

  /**
   * Open a SHORT-LIVED sandbox with its own profile dir (e.g. the mailbox code
   * reader). It is not registered under a node key; the caller must close() it.
   * The saved storageState is always applied (the profile may be stale).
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

  has(service: ServiceId): boolean {
    return this.sandboxes.has(service);
  }

  /** The existing sandbox for a service, if any (no creation). */
  get(service: ServiceId): BrowserSandbox | undefined {
    return this.sandboxes.get(service);
  }

  /** Close and forget one service's sandbox. */
  async closeSandbox(service: ServiceId): Promise<void> {
    const sb = this.sandboxes.get(service);
    if (!sb) return;
    await sb.close();
    this.sandboxes.delete(service);
  }

  /** Tear everything down (closes the browser and any Xvfb we started). */
  async dispose(): Promise<void> {
    await Promise.allSettled([...this.opening.values()]);
    for (const sb of this.sandboxes.values()) await sb.close();
    this.sandboxes.clear();
    const xvfb = this.xvfb;
    this.xvfb = null;
    this.selection = null;
    this.selectedMode = null;
    if (xvfb) xvfb.kill('SIGTERM');
  }
}
