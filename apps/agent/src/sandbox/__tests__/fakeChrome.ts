/**
 * Test double for the spawn + connectOverCDP launch path (chromeProcess.ts).
 * No real Chrome is started. Usage in a test file:
 *
 *   vi.mock('./chromeProcess.js', async (orig) =>
 *     (await import('./__tests__/fakeChrome.js')).fakeChromeProcessModule(await orig()));
 *   // and in the playwright mock:
 *   connectOverCDP: async (ws) => (await import('./__tests__/fakeChrome.js')).connectFake(ws, makeContext)
 *
 * Every spawn is recorded in `fakeChrome.spawns` with the exact executable,
 * args, env and timeout that SandboxManager passed. `launchView(spawn)` turns
 * one into the launch-option view used by older assertions (headless,
 * chromiumSandbox, proxy, locale, ...), derived only from those real values.
 */
import { EventEmitter } from 'node:events';

export const FAKE_SYSTEM_CHROME = '/fake/system/google-chrome';

export interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface FakeSpawn {
  executable: string;
  args: string[];
  env: Record<string, string | undefined>;
  timeoutMs: number;
  pid: number;
  wsEndpoint: string;
  /** Simulate the Chrome process exiting (crash, kill, normal exit). */
  exit(code?: number | null, signal?: NodeJS.Signals | null): void;
  hasExited(): boolean;
  /** CDP 'Browser.close' calls received. */
  browserCloseCalls: number;
  /** Signals sent through `terminateChrome` / proc.kill. */
  kills: string[];
  browser: (EventEmitter & Record<string, unknown>) | null;
}

interface FakeState {
  spawns: FakeSpawn[];
  /** Next spawnChrome call rejects with this error (no process is started). */
  spawnFailNext: Error | null;
  /** Next connectOverCDP call rejects with this error (the process is killed). */
  connectFailNext: Error | null;
  /** When false, Browser.close does not make the process exit (tests the kill fallback). */
  exitOnBrowserClose: boolean;
  /** Value returned by findSystemChrome. */
  systemChrome: string | null;
  nextPid: number;
}

const KEY = Symbol.for('pmh.fakeChrome');
const g = globalThis as unknown as Record<symbol, FakeState>;
export const fakeChrome: FakeState = (g[KEY] ??= {
  spawns: [],
  spawnFailNext: null,
  connectFailNext: null,
  exitOnBrowserClose: true,
  systemChrome: FAKE_SYSTEM_CHROME,
  nextPid: 50_000,
});

export function resetFakeChrome(): void {
  fakeChrome.spawns.length = 0;
  fakeChrome.spawnFailNext = null;
  fakeChrome.connectFailNext = null;
  fakeChrome.exitOnBrowserClose = true;
  fakeChrome.systemChrome = FAKE_SYSTEM_CHROME;
}

/** The SpawnedChrome-like handle returned to SandboxManager. */
function handleFor(s: FakeSpawn, exited: Promise<ExitInfo>) {
  const proc = new EventEmitter() as EventEmitter & {
    pid: number;
    spawnfile: string;
    kill: (sig?: string) => boolean;
  };
  proc.pid = s.pid;
  proc.spawnfile = s.executable;
  proc.kill = (sig = 'SIGTERM') => {
    s.kills.push(sig);
    s.exit(null, sig as NodeJS.Signals);
    return true;
  };
  return {
    proc,
    pid: s.pid,
    args: [...s.args],
    wsEndpoint: s.wsEndpoint,
    exited,
    hasExited: () => s.hasExited(),
    stderrTail: () => '',
  };
}

type Handle = ReturnType<typeof handleFor>;
const handles = new WeakMap<FakeSpawn, Handle>();

/** Replacement for chromeProcess.ts (keeps the pure helpers of the real module). */
export function fakeChromeProcessModule<T extends Record<string, unknown>>(actual: T): T {
  let port = 41_000;
  return {
    ...actual,
    findSystemChrome: () => fakeChrome.systemChrome,
    pickFreePort: async () => ++port,
    readProcessArgs: () => null,
    spawnChrome: async (opts: {
      executable: string;
      args: string[];
      env: Record<string, string | undefined>;
      timeoutMs: number;
    }) => {
      if (fakeChrome.spawnFailNext) {
        const e = fakeChrome.spawnFailNext;
        fakeChrome.spawnFailNext = null;
        throw e;
      }
      let exitInfo: ExitInfo | null = null;
      let resolveExit!: (e: ExitInfo) => void;
      const exited = new Promise<ExitInfo>((r) => (resolveExit = r));
      const portArg = opts.args.find((a) => a.startsWith('--remote-debugging-port='));
      const pid = fakeChrome.nextPid++;
      const s: FakeSpawn = {
        executable: opts.executable,
        args: [...opts.args],
        env: { ...opts.env },
        timeoutMs: opts.timeoutMs,
        pid,
        wsEndpoint: `ws://127.0.0.1:${portArg?.split('=')[1] ?? '0'}/devtools/browser/fake-${pid}`,
        browserCloseCalls: 0,
        kills: [],
        browser: null,
        hasExited: () => exitInfo !== null,
        exit: (code = 0, signal = null) => {
          if (exitInfo) return;
          exitInfo = { code, signal };
          resolveExit(exitInfo);
          // A dead process drops the CDP connection.
          s.browser?.emit('disconnected');
        },
      };
      fakeChrome.spawns.push(s);
      const h = handleFor(s, exited);
      handles.set(s, h);
      return h;
    },
    terminateChrome: async (c: Handle) => {
      if (c.hasExited()) return;
      c.proc.kill('SIGTERM');
    },
  } as T;
}

/** The recorded spawn for a DevTools endpoint. */
export function spawnFor(wsEndpoint: string): FakeSpawn {
  const s = fakeChrome.spawns.find((x) => x.wsEndpoint === wsEndpoint);
  if (!s) throw new Error(`no fake Chrome for ${wsEndpoint}`);
  return s;
}

/**
 * Launch-option view of a spawn, computed from the real args/env passed to
 * Chrome. `args` are only the Launch_Args (control flags and start URL removed).
 */
export function launchView(s: FakeSpawn): Record<string, any> {
  const control = /^--(user-data-dir|remote-debugging-port|proxy-server|proxy-bypass-list|lang)=/;
  const value = (prefix: string) => s.args.find((a) => a.startsWith(prefix))?.slice(prefix.length);
  const proxyServer = value('--proxy-server=');
  const bypass = value('--proxy-bypass-list=');
  const view: Record<string, any> = {
    userDataDir: value('--user-data-dir='),
    executablePath: s.executable,
    args: s.args.filter((a) => !control.test(a) && a !== 'about:blank'),
    allArgs: [...s.args],
    env: s.env,
    timeout: s.timeoutMs,
    headless: s.args.includes('--headless=new'),
    chromiumSandbox: !s.args.includes('--no-sandbox'),
    // A CDP-attached default context has no viewport emulation.
    viewport: null,
  };
  if (proxyServer) view.proxy = { server: proxyServer, ...(bypass ? { bypass } : {}) };
  // Overrides only: values inherited unchanged from the Agent's env are native.
  const lang = value('--lang=');
  if (lang !== undefined) {
    if (s.env.LANGUAGE !== lang) throw new Error(`--lang=${lang} without matching LANGUAGE env`);
    view.locale = lang;
  }
  if (s.env.TZ !== undefined && s.env.TZ !== process.env.TZ) view.timezoneId = s.env.TZ;
  return view;
}

/**
 * Fake `chromium.connectOverCDP`: builds the context with the test's own
 * factory (given the profile dir and the launch view) and wraps it in a fake
 * Browser whose CDP `Browser.close` makes the process exit.
 */
export async function connectFake(
  wsEndpoint: string,
  makeContext: (dir: string, view: Record<string, any>) => unknown | Promise<unknown>,
): Promise<unknown> {
  if (fakeChrome.connectFailNext) {
    const e = fakeChrome.connectFailNext;
    fakeChrome.connectFailNext = null;
    throw e;
  }
  const s = spawnFor(wsEndpoint);
  const view: Record<string, any> = { ...launchView(s), viaCdp: true };
  const ctx = await makeContext(view.userDataDir as string, view);
  let connected = true;
  const browser = new EventEmitter() as EventEmitter & Record<string, unknown>;
  browser.on('disconnected', () => {
    connected = false;
  });
  Object.assign(browser, {
    contexts: () => [ctx],
    isConnected: () => connected,
    version: () => '158.0.8127.36',
    close: async () => {
      s.exit(0, null);
    },
    newBrowserCDPSession: async () => ({
      send: async (method: string) => {
        if (method === 'Browser.close') {
          s.browserCloseCalls++;
          if (fakeChrome.exitOnBrowserClose) s.exit(0, null);
        }
        return {};
      },
      detach: async () => undefined,
    }),
  });
  s.browser = browser;
  return browser;
}
