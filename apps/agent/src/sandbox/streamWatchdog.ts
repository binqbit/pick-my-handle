/**
 * Detects a stalled frame stream for one open sandbox view (Req 6.6).
 *
 * The screencast re-arms itself every ~2s, so a healthy view gets a frame at
 * least that often even on a static page. If no frame arrives for
 * `stallMs`, `onInterrupted` fires once; the next frame re-arms detection.
 * With the defaults the UI hears about a stall at most
 * `stallMs + checkMs` = 4.5s after the last frame. The watchdog only reports;
 * it never closes the browser context.
 */
export const STREAM_STALL_MS = 4000;
export const STREAM_CHECK_MS = 500;

/** UI text for `sandboxStreamInterrupted`. */
export const STREAM_INTERRUPTED_REASON =
  'The live view stopped receiving frames. The browser session is still open; the view resumes when frames return.';

/** UI text for a rejected over-long paste/IME commit (Req 5.6). */
export function textTooLongMessage(length: number, max: number): string {
  return `Text is too long to paste (${length} characters, limit ${max}). Nothing was inserted.`;
}

export class StreamWatchdog {
  private lastFrameAt: number;
  private interrupted = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly onInterrupted: () => void,
    private readonly stallMs = STREAM_STALL_MS,
    checkMs = STREAM_CHECK_MS,
    private readonly now: () => number = Date.now,
  ) {
    this.lastFrameAt = this.now();
    this.timer = setInterval(() => this.check(), checkMs);
  }

  /** Record a delivered frame; clears an interrupted state. */
  frame(): void {
    this.lastFrameAt = this.now();
    this.interrupted = false;
  }

  /** True while the stream is considered interrupted. */
  isInterrupted(): boolean {
    return this.interrupted;
  }

  check(): void {
    if (!this.timer || this.interrupted) return;
    if (this.now() - this.lastFrameAt >= this.stallMs) {
      this.interrupted = true;
      this.onInterrupted();
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
