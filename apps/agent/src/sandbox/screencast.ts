import type { CDPSession } from 'playwright';
import type { SandboxInput, ServiceId } from '@pmh/core';
import type { BrowserSandbox } from './browserSandbox.js';

export interface ScreencastFrame {
  data: string; // base64 JPEG
  width: number;
  height: number;
}

/**
 * Streams a backend (headless) sandbox page to the UI via CDP screencast, and
 * proxies user input back into the page for manual control — so the user drives
 * the agent's session from INSIDE the app, with no separate OS window.
 *
 * Uses raw CDP over Playwright's CDPSession:
 *   - Page.startScreencast  -> Page.screencastFrame events (JPEG frames)
 *   - Page.screencastFrameAck (must ack each frame or the stream stalls)
 *   - Input.dispatchMouseEvent / dispatchKeyEvent / insertText (manual control)
 */
export class Screencast {
  private cdp: CDPSession | null = null;
  private lastWidth = 1280;
  private lastHeight = 800;
  private keepAlive: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly sandbox: BrowserSandbox,
    private readonly onFrame: (f: ScreencastFrame) => void,
  ) {}

  async start(): Promise<void> {
    const page = this.sandbox.getPage();
    const context = this.sandbox.getContext();
    if (!page || !context) throw new Error('sandbox not opened');

    this.cdp = await context.newCDPSession(page);

    this.cdp.on('Page.screencastFrame', (params) => {
      const p = params as { data: string; sessionId: number; metadata?: { deviceWidth?: number; deviceHeight?: number } };
      if (p.metadata?.deviceWidth) this.lastWidth = p.metadata.deviceWidth;
      if (p.metadata?.deviceHeight) this.lastHeight = p.metadata.deviceHeight;
      this.onFrame({ data: p.data, width: this.lastWidth, height: this.lastHeight });
      // Must ack or the stream stops after the first frame.
      this.cdp?.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => undefined);
    });

    const begin = () =>
      this.cdp
        ?.send('Page.startScreencast', {
          format: 'jpeg',
          quality: 60,
          maxWidth: 1280,
          maxHeight: 800,
          everyNthFrame: 1,
        })
        .catch(() => undefined);
    await begin();

    // When the FormAgent navigates the page (clicks Next → new document), CDP
    // can pause the screencast; re-arm it so the live view keeps streaming
    // instead of freezing on the old frame.
    this.cdp.on('Page.frameNavigated', () => {
      void begin();
    });
    page.on('load', () => void begin());

    // CDP screencast is change-driven: a fully static page (or one that finished
    // loading AFTER the last frame, e.g. while the agent is paused) can freeze on
    // a stale/blank frame. Keep the view live two ways:
    //  1) a cheap mouse-move nudge to trigger a repaint, and
    //  2) periodically RE-ARM the screencast, which forces a fresh full frame of
    //     whatever is on screen right now (fixes the "white frame" after pause/
    //     late load).
    let nudgeX = 1;
    let ticks = 0;
    this.keepAlive = setInterval(() => {
      nudgeX = nudgeX === 1 ? 2 : 1;
      this.cdp?.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nudgeX, y: 1 }).catch(() => undefined);
      ticks += 1;
      // Every ~1.6s force a fresh full frame regardless of page activity.
      if (ticks % 4 === 0) void begin();
    }, 400);
  }

  /** Forward one user input event into the page via CDP. */
  async input(ev: SandboxInput): Promise<void> {
    const cdp = this.cdp;
    if (!cdp) return;
    try {
      switch (ev.kind) {
        case 'mousemove':
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: ev.x,
            y: ev.y,
            buttons: ev.buttons ?? 0,
          });
          break;
        case 'mousedown':
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: ev.x,
            y: ev.y,
            button: ev.button ?? 'left',
            buttons: 1,
            clickCount: ev.clickCount ?? 1,
          });
          break;
        case 'mouseup':
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: ev.x,
            y: ev.y,
            button: ev.button ?? 'left',
            buttons: 0,
            clickCount: ev.clickCount ?? 1,
          });
          break;
        case 'click': {
          const button = ev.button ?? 'left';
          const clickCount = ev.clickCount ?? 1;
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ev.x, y: ev.y, button, buttons: 1, clickCount });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ev.x, y: ev.y, button, buttons: 0, clickCount });
          break;
        }
        case 'scroll':
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: ev.x, y: ev.y, deltaX: ev.deltaX ?? 0, deltaY: ev.deltaY });
          break;
        case 'key':
          await this.dispatchKey(ev.key, ev.modifiers ?? 0);
          break;
        case 'text':
          // Printable text: insertText is the reliable path for IME/layout.
          await cdp.send('Input.insertText', { text: ev.text });
          break;
      }
    } catch {
      // Input failures are non-fatal; the next frame will reflect reality.
    }
  }

  /**
   * Dispatch a non-text key (Backspace, Delete, arrows, Enter, Tab, shortcuts…)
   * with the CDP fields Chromium needs: a `rawKeyDown`/`keyUp` pair carrying the
   * DOM `code`, `key`, and Windows virtual key-code so editing keys actually
   * take effect (the previous keyDown-with-only-`key` did nothing for these).
   */
  private async dispatchKey(key: string, modifiers: number): Promise<void> {
    const cdp = this.cdp;
    if (!cdp) return;
    const info = KEY_MAP[key];
    const base: Record<string, unknown> = {
      modifiers,
      key,
      ...(info?.code ? { code: info.code } : {}),
      ...(info?.vk !== undefined ? { windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk } : {}),
    };
    // Keys that also produce text (Enter) carry a text payload on keyDown.
    const text = key === 'Enter' ? '\r' : undefined;
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...(text ? { text } : {}) });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async stop(): Promise<void> {
    if (this.keepAlive) {
      clearInterval(this.keepAlive);
      this.keepAlive = null;
    }
    if (!this.cdp) return;
    try {
      await this.cdp.send('Page.stopScreencast');
    } catch {
      /* ignore */
    }
    try {
      await this.cdp.detach();
    } catch {
      /* ignore */
    }
    this.cdp = null;
  }
}

/** DOM code + Windows virtual key-code for non-text keys CDP needs explicitly. */
const KEY_MAP: Record<string, { code?: string; vk?: number }> = {
  Backspace: { code: 'Backspace', vk: 8 },
  Tab: { code: 'Tab', vk: 9 },
  Enter: { code: 'Enter', vk: 13 },
  Escape: { code: 'Escape', vk: 27 },
  Delete: { code: 'Delete', vk: 46 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
  PageUp: { code: 'PageUp', vk: 33 },
  PageDown: { code: 'PageDown', vk: 34 },
  Control: { code: 'ControlLeft', vk: 17 },
  Shift: { code: 'ShiftLeft', vk: 16 },
  Alt: { code: 'AltLeft', vk: 18 },
  Meta: { code: 'MetaLeft', vk: 91 },
  ' ': { code: 'Space', vk: 32 },
  a: { code: 'KeyA', vk: 65 },
  c: { code: 'KeyC', vk: 67 },
  v: { code: 'KeyV', vk: 86 },
  x: { code: 'KeyX', vk: 88 },
  z: { code: 'KeyZ', vk: 90 },
};

/** Owns active screencasts keyed by service. */
export class ScreencastManager {
  private active = new Map<ServiceId, Screencast>();

  async open(
    service: ServiceId,
    sandbox: BrowserSandbox,
    onFrame: (f: ScreencastFrame) => void,
  ): Promise<void> {
    await this.close(service);
    const sc = new Screencast(sandbox, onFrame);
    await sc.start();
    this.active.set(service, sc);
  }

  async input(service: ServiceId, ev: SandboxInput): Promise<void> {
    await this.active.get(service)?.input(ev);
  }

  async close(service: ServiceId): Promise<void> {
    const sc = this.active.get(service);
    if (!sc) return;
    await sc.stop();
    this.active.delete(service);
  }

  async dispose(): Promise<void> {
    for (const sc of this.active.values()) await sc.stop();
    this.active.clear();
  }
}
