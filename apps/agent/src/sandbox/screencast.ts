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

    await this.cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 60,
      maxWidth: 1280,
      maxHeight: 800,
      everyNthFrame: 1,
    });

    // CDP screencast is change-driven: a fully static page yields only the
    // initial frame. Keep the view live by nudging a repaint on a timer when
    // the user is watching (cheap: a no-op mouse move). Real registration pages
    // animate on their own; this only matters for static placeholders.
    let nudgeX = 1;
    this.keepAlive = setInterval(() => {
      // Alternate the coordinate so Chromium registers a change and repaints.
      nudgeX = nudgeX === 1 ? 2 : 1;
      this.cdp?.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nudgeX, y: 1 }).catch(() => undefined);
    }, 400);
  }

  /** Forward one user input event into the page via CDP. */
  async input(ev: SandboxInput): Promise<void> {
    const cdp = this.cdp;
    if (!cdp) return;
    try {
      switch (ev.kind) {
        case 'mousemove':
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ev.x, y: ev.y });
          break;
        case 'click': {
          const button = ev.button ?? 'left';
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ev.x, y: ev.y, button, clickCount: 1 });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ev.x, y: ev.y, button, clickCount: 1 });
          break;
        }
        case 'scroll':
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: ev.x, y: ev.y, deltaX: 0, deltaY: ev.deltaY });
          break;
        case 'key':
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ev.key });
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ev.key });
          break;
        case 'text':
          await cdp.send('Input.insertText', { text: ev.text });
          break;
      }
    } catch {
      // Input failures are non-fatal; the next frame will reflect reality.
    }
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
