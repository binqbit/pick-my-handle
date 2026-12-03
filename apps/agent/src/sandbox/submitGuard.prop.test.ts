import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  SUBMIT_RESULT_TIMEOUT_MS,
  SubmitGuard,
  type PageState,
  type SubmitGuardState,
  type SubmitGuardTimer,
} from "./submitGuard";

/** Deterministic manual timer: time only advances via `advance(ms)`. */
class ManualTimer implements SubmitGuardTimer {
  now = 0;
  setCalls = 0;
  private nextId = 1;
  private tasks = new Map<number, { at: number; fn: () => void }>();

  setTimeout(fn: () => void, ms: number): unknown {
    this.setCalls++;
    const id = this.nextId++;
    this.tasks.set(id, { at: this.now + ms, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number);
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.tasks) {
        if (entry[1].at <= target && (!next || entry[1].at < next[1].at)) next = entry;
      }
      if (!next) break;
      this.tasks.delete(next[0]);
      this.now = next[1].at;
      next[1].fn();
    }
    this.now = target;
  }
}

type Event =
  | { kind: "submit" }
  | { kind: "reconnect" }
  | { kind: "outcome"; outcome: "accepted" | "rejected" | "undetermined" }
  | { kind: "tick"; ms: number }
  | { kind: "navigate"; url: string; frame: string };

const eventArb: fc.Arbitrary<Event> = fc.oneof(
  { weight: 4, arbitrary: fc.constant<Event>({ kind: "submit" }) },
  { weight: 3, arbitrary: fc.constant<Event>({ kind: "reconnect" }) },
  {
    weight: 2,
    arbitrary: fc
      .constantFrom("accepted" as const, "rejected" as const, "undetermined" as const)
      .map<Event>((outcome) => ({ kind: "outcome", outcome })),
  },
  {
    weight: 2,
    arbitrary: fc
      .oneof(
        fc.integer({ min: 0, max: SUBMIT_RESULT_TIMEOUT_MS - 1 }),
        fc.integer({ min: SUBMIT_RESULT_TIMEOUT_MS, max: 3 * SUBMIT_RESULT_TIMEOUT_MS }),
      )
      .map<Event>((ms) => ({ kind: "tick", ms })),
  },
  {
    weight: 1,
    arbitrary: fc
      .record({ url: fc.webUrl(), frame: fc.string({ maxLength: 10 }) })
      .map<Event>(({ url, frame }) => ({ kind: "navigate", url, frame })),
  },
);

describe("SubmitGuard properties", () => {
  // Feature: browser-session-reliability, Property 17: Охоронець повторної відправки форми — машина станів з трьома результатами
  // **Validates: Requirements 2.9, 5.11, 5.12**
  it("rejects repeated submits before the result, reports page state after it, never auto re-submits", () => {
    fc.assert(
      fc.property(fc.array(eventArb, { minLength: 1, maxLength: 40 }), (tail) => {
        const events: Event[] = [{ kind: "submit" }, ...tail];
        const timer = new ManualTimer();
        let page: PageState = { url: "https://example.com/form", frame: "main" };
        const reports: (PageState | null)[] = [];
        const undeterminedCalls: (PageState | null)[] = [];
        const guard = new SubmitGuard({
          timer,
          getPageState: () => ({ ...page }),
          onPageStateReport: (s) => reports.push(s),
          onUndetermined: (s) => undeterminedCalls.push(s),
        });

        // Reference model.
        // Cast keeps the declared union: `model` is also set to "undetermined"
        // inside the enterUndetermined closure, which TS flow analysis can't see.
        let model = "idle" as SubmitGuardState;
        let deadline = 0;
        let submitted = false;
        let allowedSubmits = 0;
        let expectedUndetermined = 0;

        const enterUndetermined = () => {
          model = "undetermined";
          expectedUndetermined++;
          expect(undeterminedCalls.length).toBe(expectedUndetermined);
          expect(undeterminedCalls[expectedUndetermined - 1]).toEqual(page);
        };

        for (const ev of events) {
          switch (ev.kind) {
            case "submit": {
              const reportsBefore = reports.length;
              const d = guard.submit();
              if (submitted) {
                // Every repeated submit reports the current page state.
                expect(reports.length).toBe(reportsBefore + 1);
                expect(reports[reports.length - 1]).toEqual(page);
              } else {
                expect(reports.length).toBe(reportsBefore);
              }
              expect(d.pageState).toEqual(page);
              if (model === "pending") {
                expect(d.allowed).toBe(false);
                if (!d.allowed) {
                  expect(d.reason).toBe("pending");
                  expect(d.requiresUserConfirmation).toBe(false);
                }
              } else if (model === "undetermined") {
                expect(d.allowed).toBe(false);
                if (!d.allowed) {
                  expect(d.reason).toBe("undetermined");
                  expect(d.requiresUserConfirmation).toBe(true);
                }
              } else {
                expect(d.allowed).toBe(true);
                submitted = true;
                allowedSubmits++;
                model = "pending";
                deadline = timer.now + SUBMIT_RESULT_TIMEOUT_MS;
              }
              break;
            }
            case "reconnect": {
              const reportsBefore = reports.length;
              const s = guard.reconnect();
              expect(s).toEqual(page);
              expect(reports.length).toBe(submitted ? reportsBefore + 1 : reportsBefore);
              break;
            }
            case "outcome": {
              const ok = guard.resolve(ev.outcome);
              expect(ok).toBe(model === "pending");
              if (model === "pending") {
                if (ev.outcome === "undetermined") enterUndetermined();
                else model = ev.outcome;
              }
              break;
            }
            case "tick": {
              const target = timer.now + ev.ms;
              timer.advance(ev.ms);
              if (model === "pending" && deadline <= target) enterUndetermined();
              break;
            }
            case "navigate":
              page = { url: ev.url, frame: ev.frame };
              break;
          }

          expect(guard.getState()).toBe(model);
          // No automatic re-submit: a result window is only opened by an allowed explicit submit.
          expect(timer.setCalls).toBe(allowedSubmits);
          expect(undeterminedCalls.length).toBe(expectedUndetermined);
        }
        guard.dispose();
      }),
      { numRuns: 100 },
    );
  });
});
