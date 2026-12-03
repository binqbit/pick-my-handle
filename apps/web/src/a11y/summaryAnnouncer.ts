/**
 * Debounced summary announcer for streaming availability results (Req 14.14).
 *
 * Each `arrived(done, total)` call records the latest progress and restarts a
 * quiet-window timer. Only when `quietMs` passes with no further arrival is a
 * single summary announced ("7 of 12 results in"), so screen readers never
 * hear one message per card.
 */

export type SummaryFormat = (done: number, total: number) => string;

export interface SummaryAnnouncerOptions {
  /** Quiet window in ms with no new arrival before announcing. */
  quietMs: number;
  /** Sink for the summary text, usually `useLiveRegion().announce`. */
  announce: (text: string) => void;
  /** Optional custom message formatter. */
  format?: SummaryFormat;
}

export interface SummaryAnnouncer {
  /** Record a result arrival with the current progress; restarts the quiet window. */
  arrived(done: number, total: number): void;
  /** Announce the pending summary now (if any) and clear the timer. */
  flush(): void;
  /** Drop the pending summary and clear the timer without announcing. */
  cancel(): void;
}

export const defaultSummaryFormat: SummaryFormat = (done, total) =>
  total > 0 && done >= total ? `All ${total} results in` : `${done} of ${total} results in`;

export function createSummaryAnnouncer({
  quietMs,
  announce,
  format = defaultSummaryFormat,
}: SummaryAnnouncerOptions): SummaryAnnouncer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { done: number; total: number } | null = null;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = () => {
    clear();
    if (pending === null) return;
    const { done, total } = pending;
    pending = null;
    announce(format(done, total));
  };

  return {
    arrived(done, total) {
      pending = { done, total };
      clear();
      timer = setTimeout(flush, quietMs);
    },
    flush,
    cancel() {
      clear();
      pending = null;
    },
  };
}
