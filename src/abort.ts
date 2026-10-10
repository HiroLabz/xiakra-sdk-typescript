/**
 * One call's cancellation: the caller's signal and the SDK's clock, composed.
 *
 * A caller's `AbortSignal` is the ordinary cancel-on-unmount path in React and Next.js,
 * so it is combined with the timeout — `AbortSignal.any`, which the package's Node floor
 * guarantees — rather than overwritten by it. Which of the two fired is reported back:
 * a user who navigated away did not hit a timeout, and logging it as one sends whoever
 * reads the trace after a latency problem that never happened.
 *
 * The clock is re-armable so a stream can time out on *idle* instead of elapsed time —
 * a long agent run legitimately streams for minutes, and the question is only ever
 * whether anything is still arriving.
 */

import { AbortError, HiroError, TimeoutError } from "./errors";

export type Deadline = {
  /** Passed to `fetch`; aborts when the caller's signal does, or when the clock runs out. */
  signal: AbortSignal;
  /** Which source aborted, as the SDK's own error; `undefined` while both are live. */
  abortError(): HiroError | undefined;
  /** Restarts the clock — one frame off the wire is proof the connection is alive. */
  touch(): void;
  /** Disarms the clock. Always call it: an armed timer holds the event loop open. */
  release(): void;
};

export function deadline(timeoutMs: number, caller?: AbortSignal | null): Deadline {
  const clock = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const release = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const arm = (): void => {
    timer = setTimeout(() => clock.abort(new TimeoutError(timeoutMs)), timeoutMs);
  };

  arm();
  const sources = caller === undefined || caller === null ? [clock.signal] : [caller, clock.signal];

  return {
    signal: sources.length === 1 ? clock.signal : AbortSignal.any(sources),
    abortError: () => {
      if (caller?.aborted === true) return new AbortError();
      if (clock.signal.aborted) return new TimeoutError(timeoutMs);
      return undefined;
    },
    touch: () => {
      release();
      arm();
    },
    release,
  };
}

/**
 * A promise that rejects the moment the deadline aborts, and otherwise never settles.
 *
 * A `ReadableStream` read cannot be cancelled from outside, so a stalled stream is
 * raced against this instead. One listener serves the whole stream: attaching one per
 * read would pile thousands onto a signal that may never fire.
 */
export function whenAborted(clock: Deadline): Promise<never> {
  const promise = new Promise<never>((_resolve, reject) => {
    const fail = (): void => {
      reject(clock.abortError() ?? new AbortError());
    };
    if (clock.signal.aborted) fail();
    else clock.signal.addEventListener("abort", fail, { once: true });
  });
  promise.catch(() => undefined);
  return promise;
}
