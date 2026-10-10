/**
 * Cancellation, and telling the two kinds of it apart.
 *
 * The caller's `AbortSignal` and the SDK's timeout are composed rather than one
 * replacing the other, so both of these have to abort the request — and each has to
 * say which one it was: a user who navigated away did not hit a latency problem.
 */

import { describe, expect, it, vi } from "vitest";
import { ABORT_ERROR_CODE, TIMEOUT_ERROR_CODE } from "./constants";
import { AbortError, HiroError, TimeoutError } from "./errors";
import { hiroFetch, type ClientConfig } from "./http";

const config: ClientConfig = {
  apiKey: "k",
  baseUrl: "https://api.test",
  product: "hiro-console",
};

/** A fetch that only ever settles when the request is aborted, as a stalled server does. */
function hangingFetch(): ReturnType<typeof vi.fn> {
  return vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason as Error);
        });
      })
  );
}

const IMPATIENT = { ...config, retryDelayMs: 0, maxRetries: 0 };

/**
 * 5a: the caller's signal used to be overwritten by the SDK's timeout.
 *
 * Cancel-on-unmount is the normal path in React, so a discarded signal is a request
 * that runs to completion after the component that wanted it is gone.
 */
describe("cancelling a request", () => {
  it("aborts when the caller's own signal fires", async () => {
    const fetchMock = hangingFetch();
    const controller = new AbortController();
    const pending = hiroFetch("/v1/agents", { signal: controller.signal }, { ...IMPATIENT, fetch: fetchMock });
    controller.abort();

    await expect(pending).rejects.toBeInstanceOf(AbortError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts when the timeout elapses", async () => {
    const fetchMock = hangingFetch();
    await expect(
      hiroFetch("/v1/agents", { timeoutMs: 5 }, { ...IMPATIENT, fetch: fetchMock })
    ).rejects.toBeInstanceOf(TimeoutError);
  });

  it("tells a cancellation and a timeout apart, so neither is reported as the other", async () => {
    const fetchMock = hangingFetch();
    const controller = new AbortController();
    const cancelled = hiroFetch(
      "/v1/agents",
      { signal: controller.signal, timeoutMs: 60_000 },
      { ...IMPATIENT, fetch: fetchMock }
    ).catch((error: unknown) => error);
    controller.abort();

    const timedOut = await hiroFetch("/v1/agents", { timeoutMs: 5 }, { ...IMPATIENT, fetch: fetchMock }).catch(
      (error: unknown) => error
    );

    expect((await cancelled as HiroError).code).toBe(ABORT_ERROR_CODE);
    expect((timedOut as HiroError).code).toBe(TIMEOUT_ERROR_CODE);
    expect(await cancelled).not.toBeInstanceOf(TimeoutError);
    expect(timedOut).not.toBeInstanceOf(AbortError);
  });

  it("gives up mid-backoff rather than sleeping out a retry nobody wants", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 503 }));
    const controller = new AbortController();
    const pending = hiroFetch(
      "/v1/agents",
      { signal: controller.signal },
      { ...config, fetch: fetchMock, retryDelayMs: 30_000 }
    );
    await Promise.resolve();
    controller.abort();

    await expect(pending).rejects.toBeInstanceOf(AbortError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never starts the request when the caller's signal has already fired", async () => {
    const fetchMock = hangingFetch();
    await expect(
      hiroFetch("/v1/agents", { signal: AbortSignal.abort() }, { ...IMPATIENT, fetch: fetchMock })
    ).rejects.toBeInstanceOf(AbortError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/** 5b: a 90-second extraction and a two-second read cannot share one number. */
describe("a per-request timeout", () => {
  it("overrides a client default that would have allowed the call", async () => {
    const fetchMock = hangingFetch();
    const error = await hiroFetch(
      "/v1/agents",
      { timeoutMs: 5 },
      { ...IMPATIENT, fetch: fetchMock, timeoutMs: 60_000 }
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as HiroError).message).toContain("5ms");
  });

  it("is not sent to the server as a request field", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await hiroFetch("/v1/agents", { timeoutMs: 1_000 }, { ...config, fetch: fetchMock });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit & { timeoutMs?: number };
    expect(init.timeoutMs).toBeUndefined();
  });
});

