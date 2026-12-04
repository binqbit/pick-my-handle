/**
 * Spawns Google Chrome as a plain child process and exposes its DevTools
 * endpoint (Req 4.1-4.4, 10.5).
 *
 * Why not Playwright's launchPersistentContext: it adds ~40 of its own flags
 * (--disable-extensions, --use-mock-keychain, --disable-sync, ...) and the page
 * reports `navigator.webdriver === true`. A Chrome spawned here gets only the
 * Agent's closed Launch_Args set and is attached with `connectOverCDP`.
 *
 * DevTools transport, measured with Chrome 158 on Xvfb:
 *  - `--remote-debugging-port=<explicit port>`: navigator.webdriver === false;
 *  - `--remote-debugging-port=0`: navigator.webdriver === true (even with no
 *    client attached);
 *  - `--remote-debugging-pipe`: navigator.webdriver === true.
 * So the Agent picks a free loopback port itself and passes it explicitly.
 * Chrome binds it on 127.0.0.1 by default (falls back to [::1] if taken); the
 * endpoint is checked to be loopback before anything connects to it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';

/** Where the official Google Chrome is looked up when no browserPath is set. */
export const SYSTEM_CHROME_CANDIDATES: readonly string[] = [
  '/run/current-system/sw/bin/google-chrome',
  '/run/current-system/sw/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/opt/google/chrome/chrome',
];

/** First installed system Google Chrome, or null. */
export function findSystemChrome(exists: (p: string) => boolean = existsSync): string | null {
  return SYSTEM_CHROME_CANDIDATES.find((p) => exists(p)) ?? null;
}

/** A free TCP port on 127.0.0.1 (the OS picks it; the socket is closed again). */
export function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port > 0 ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

const DEVTOOLS_LINE = /DevTools listening on (ws:\/\/\S+)/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** True when the DevTools endpoint only listens on the loopback interface. */
export function isLoopbackEndpoint(wsEndpoint: string): boolean {
  try {
    const u = new URL(wsEndpoint);
    return u.protocol === 'ws:' && LOOPBACK_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

const STDERR_TAIL_CHARS = 2000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface SpawnedChrome {
  proc: ChildProcess;
  pid: number | null;
  /** Arguments passed to the executable (without the executable itself). */
  args: string[];
  wsEndpoint: string;
  /** Resolves when the process has exited (never rejects). */
  exited: Promise<ExitInfo>;
  hasExited(): boolean;
  stderrTail(): string;
}

/** Chrome processes started by this Agent process that are still running. */
const liveChromes = new Set<ChildProcess>();
let exitHookInstalled = false;

/**
 * Kill still-running Chromes when the Agent process exits normally, so a
 * profile is not left held by an orphan. A Chrome orphaned by a hard kill of
 * the Agent is found and stopped by `killOrphanChrome` on the next launch.
 */
function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const p of liveChromes) {
      try {
        p.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });
}

export interface SpawnChromeOptions {
  executable: string;
  args: string[];
  env: Record<string, string | undefined>;
  /** Give up (and kill the process) when DevTools is not up within this time. */
  timeoutMs: number;
  spawnFn?: typeof spawn;
}

/**
 * Spawn Chrome and wait for its DevTools endpoint. On failure (spawn error,
 * early exit, timeout, non-loopback endpoint) the process is killed, its exit
 * awaited, and an Error naming the cause and the stderr tail is thrown.
 */
export async function spawnChrome(opts: SpawnChromeOptions): Promise<SpawnedChrome> {
  const spawnFn = opts.spawnFn ?? spawn;
  let stderr = '';
  let exitInfo: ExitInfo | null = null;
  let spawnError: Error | null = null;
  let resolveExit!: (e: ExitInfo) => void;
  const exited = new Promise<ExitInfo>((r) => (resolveExit = r));

  const proc = spawnFn(opts.executable, opts.args, {
    env: opts.env as NodeJS.ProcessEnv,
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: false,
  });
  liveChromes.add(proc);
  installExitHook();
  const markExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (exitInfo) return;
    exitInfo = { code, signal };
    liveChromes.delete(proc);
    resolveExit(exitInfo);
  };
  proc.once('exit', markExit);
  proc.once('error', (e: Error) => {
    spawnError ??= e;
    // A spawn error (ENOENT, EACCES) means there is no process to wait for.
    if (typeof proc.pid !== 'number') markExit(null, null);
  });
  // Always drain stderr: Chrome logs a lot and would block on a full pipe.
  let wsEndpoint: string | null = null;
  proc.stderr?.on('data', (d: Buffer | string) => {
    stderr = (stderr + String(d)).slice(-STDERR_TAIL_CHARS);
    if (!wsEndpoint) {
      const m = DEVTOOLS_LINE.exec(stderr);
      if (m) wsEndpoint = m[1]!;
    }
  });

  const tail = () => stderr.trim().split('\n').slice(-5).join(' | ');
  const deadline = Date.now() + opts.timeoutMs;
  let failure: string | null = null;
  while (!wsEndpoint) {
    if (spawnError) {
      failure = `spawn failed: ${(spawnError as Error).message}`;
      break;
    }
    if (exitInfo) {
      const e = exitInfo as ExitInfo;
      failure = `Chrome exited before DevTools was ready (code=${e.code}, signal=${e.signal})`;
      break;
    }
    if (Date.now() >= deadline) {
      failure = `Chrome did not start within ${opts.timeoutMs} ms`;
      break;
    }
    await sleep(25);
  }
  if (!failure && wsEndpoint && !isLoopbackEndpoint(wsEndpoint)) {
    failure = `DevTools endpoint is not loopback-only: ${wsEndpoint}`;
  }
  const spawned: SpawnedChrome = {
    proc,
    pid: typeof proc.pid === 'number' ? proc.pid : null,
    args: [...opts.args],
    wsEndpoint: wsEndpoint ?? '',
    exited,
    hasExited: () => exitInfo !== null,
    stderrTail: tail,
  };
  if (failure) {
    await terminateChrome(spawned, 0);
    const t = tail();
    throw new Error(`${failure}${t ? `; stderr: ${t}` : ''}`);
  }
  return spawned;
}

/** Wait until the process exited or `ms` elapsed; true when it exited. */
async function waitExit(c: SpawnedChrome, ms: number): Promise<boolean> {
  if (c.hasExited()) return true;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((r) => {
    timer = setTimeout(() => r(false), ms);
  });
  const done = await Promise.race([c.exited.then(() => true as const), timeout]);
  if (timer) clearTimeout(timer);
  return done || c.hasExited();
}

/**
 * Stop a spawned Chrome: wait `graceMs` for it to exit on its own (after a
 * Browser.close), then SIGTERM, then SIGKILL. Resolves once it has exited or
 * the kill was sent and a final wait elapsed.
 */
export async function terminateChrome(c: SpawnedChrome, graceMs = 3000): Promise<void> {
  if (graceMs > 0 && (await waitExit(c, graceMs))) return;
  if (c.hasExited()) return;
  try {
    c.proc.kill('SIGTERM');
  } catch {
    /* already gone */
  }
  if (await waitExit(c, 2000)) return;
  try {
    c.proc.kill('SIGKILL');
  } catch {
    /* already gone */
  }
  await waitExit(c, 2000);
}

/**
 * Real command line of a running process from /proc (what Chrome actually
 * got, including flags added by a wrapper script), or null.
 */
export function readProcessArgs(pid: number): string[] | null {
  try {
    const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    let args = raw.split('\0').filter(Boolean);
    // Chrome may rewrite argv into one space-joined string; split it back.
    if (args.length === 1) args = args[0]!.split(' ');
    return args.length ? args : null;
  } catch {
    return null;
  }
}
