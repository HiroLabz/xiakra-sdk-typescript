import { describe, expect, it, vi } from "vitest";
import {
  CLIENT_VERSION_HEADER,
  IDEMPOTENCY_HEADER,
  INVOKE_PATH,
  RESUME_PATH,
  SDK_VERSION,
  STREAM_PATH,
  TRANSPORT_ERROR_CODE,
  WAND_PATH,
} from "./constants";
import { HiroError, RateLimitError, ValidationError } from "./errors";
import { hiroFetch, isReplayable, type ClientConfig } from "./http";

const config: ClientConfig = {
  apiKey: "k",
  baseUrl: "https://api.test",
  product: "hiro-console",
};

const ROWS_PATH = "/v1/agents/a_1/tables/tbl_1/rows";

function headersOf(
  fetchMock: ReturnType<typeof vi.fn>,
  call = 0
): Record<string, string> {
  const init = fetchMock.mock.calls[call]?.[1] as RequestInit;
  return init.headers as Record<string, string>;
}

describe("hiroFetch", () => {
  it("sends the bearer token", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock });
    expect(headersOf(fetchMock).Authorization).toBe("Bearer k");
  });

  it("retries a 429 and then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const result = await hiroFetch(
      "/v1/agents",
      {},
      { ...config, fetch: fetchMock, retryDelayMs: 0 }
    );
    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up after the retry budget and throws a typed error", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "rate_limited", message: "Slow down." } }), {
        status: 429,
      })
    );
    await expect(
      hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock, retryDelayMs: 0 })
    ).rejects.toBeInstanceOf(RateLimitError);
  });

  it("does not retry a status the API calls permanent", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ error: { message: "no" } }), { status: 422 }));
    await expect(
      hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock, retryDelayMs: 0 })
    ).rejects.toBeInstanceOf(ValidationError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns undefined for a 204 rather than parsing an empty body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    await expect(
      hiroFetch("/v1/agents/a/tables/t/rows/r", { method: "DELETE" }, { ...config, fetch: fetchMock })
    ).resolves.toBeUndefined();
  });

  it("prefers the server's Retry-After over its own backoff", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 503, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    await expect(
      hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock, retryDelayMs: 999_999 })
    ).resolves.toEqual({ ok: 1 });
  });

  it("stamps an Idempotency-Key on a write", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await hiroFetch("/v1/agent/invoke", { method: "POST" }, { ...config, fetch: fetchMock });
    expect(headersOf(fetchMock)[IDEMPOTENCY_HEADER]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("leaves a GET without an Idempotency-Key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock });
    expect(headersOf(fetchMock)[IDEMPOTENCY_HEADER]).toBeUndefined();
  });

  it("keeps a caller-supplied Idempotency-Key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await hiroFetch(
      "/v1/agent/invoke",
      { method: "POST", headers: { [IDEMPOTENCY_HEADER]: "mine" } },
      { ...config, fetch: fetchMock }
    );
    expect(headersOf(fetchMock)[IDEMPOTENCY_HEADER]).toBe("mine");
  });

  it("sends the same key on every retry of one logical call", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    await hiroFetch(
      "/v1/agent/invoke",
      { method: "POST" },
      { ...config, fetch: fetchMock, retryDelayMs: 0 }
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const keys = fetchMock.mock.calls.map((_, index) => headersOf(fetchMock, index)[IDEMPOTENCY_HEADER]);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  });

});

describe("isReplayable", () => {
  it("refuses to replay a write with no idempotency header", () => {
    expect(isReplayable("POST", INVOKE_PATH, {})).toBe(false);
    expect(isReplayable("PATCH", INVOKE_PATH, {})).toBe(false);
    expect(isReplayable("DELETE", INVOKE_PATH, {})).toBe(false);
  });

  it("allows a keyed write only on a route that deduplicates on the key", () => {
    const keyed = { [IDEMPOTENCY_HEADER]: "k" };
    expect(isReplayable("POST", INVOKE_PATH, keyed)).toBe(true);
    expect(isReplayable("POST", "/v1/documents/extract", keyed)).toBe(true);
    expect(isReplayable("POST", RESUME_PATH, keyed)).toBe(true);
    expect(isReplayable("POST", STREAM_PATH, keyed)).toBe(false);
    expect(isReplayable("POST", ROWS_PATH, keyed)).toBe(false);
    expect(isReplayable("POST", WAND_PATH, keyed)).toBe(false);
  });

  it("keys the allowlist on the route, ignoring any query string", () => {
    expect(isReplayable("POST", `${INVOKE_PATH}?trace=1`, { [IDEMPOTENCY_HEADER]: "k" })).toBe(true);
  });

  it("always allows reads", () => {
    expect(isReplayable("GET", ROWS_PATH, {})).toBe(true);
    expect(isReplayable("head", ROWS_PATH, {})).toBe(true);
  });
});

/**
 * C1: a stamped key is not proof a replay is safe.
 *
 * Only invoke, resume, extract and workflow execute replay a stored result for the
 * header; every other write discards it, so retrying one runs its side effect a second time.
 */
describe("a write the API does not deduplicate", () => {
  const transient = () =>
    vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));

  it.each([
    ["a stream", STREAM_PATH],
    ["a row insert", ROWS_PATH],
    ["a charged wand call", WAND_PATH],
  ])("is never replayed after a 503: %s", async (_name, path) => {
    const fetchMock = transient();
    await expect(
      hiroFetch(path, { method: "POST" }, { ...config, fetch: fetchMock, retryDelayMs: 0 })
    ).rejects.toBeInstanceOf(HiroError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is not replayed even when the caller supplies a key of their own", async () => {
    const fetchMock = transient();
    await expect(
      hiroFetch(
        WAND_PATH,
        { method: "POST", headers: { [IDEMPOTENCY_HEADER]: "mine" } },
        { ...config, fetch: fetchMock, retryDelayMs: 0 }
      )
    ).rejects.toBeInstanceOf(HiroError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("carries no generated key, because the route would only discard it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await hiroFetch(WAND_PATH, { method: "POST" }, { ...config, fetch: fetchMock });
    expect(headersOf(fetchMock)[IDEMPOTENCY_HEADER]).toBeUndefined();
  });

  it("still replays /invoke, which does deduplicate", async () => {
    const fetchMock = transient();
    await hiroFetch(INVOKE_PATH, { method: "POST" }, { ...config, fetch: fetchMock, retryDelayMs: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

/** M18: two spellings of one header means Node joins them, so neither key matches. */
describe("a caller-supplied header whose casing differs", () => {
  it("replaces the SDK's own rather than sitting beside it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await hiroFetch(
      INVOKE_PATH,
      { method: "POST", headers: { "idempotency-key": "mine" } },
      { ...config, fetch: fetchMock }
    );
    const headers = headersOf(fetchMock);
    const spellings = Object.keys(headers).filter(
      (name) => name.toLowerCase() === IDEMPOTENCY_HEADER.toLowerCase()
    );
    expect(spellings).toEqual([IDEMPOTENCY_HEADER]);
    expect(headers[IDEMPOTENCY_HEADER]).toBe("mine");
  });
});

/** 5d: a 422 that names no field, and a failure with no id, are both unsupportable. */
describe("a failure's context", () => {
  const validation = () =>
    new Response(
      JSON.stringify({
        error: {
          code: "bad_request",
          message: "Invalid input.",
          details: { issues: [{ field: "message", reason: "required" }] },
        },
      }),
      { status: 422, headers: { "x-request-id": "req_abc123" } }
    );

  it("carries details and the request id off the response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(validation());
    const error = (await hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock }).catch(
      (cause: unknown) => cause
    )) as HiroError;

    expect(error.details).toEqual({ issues: [{ field: "message", reason: "required" }] });
    expect(error.requestId).toBe("req_abc123");
    expect(error.toString()).toContain("req_abc123");
    expect(error.toString()).toContain("422");
  });

  it("leaves the request id undefined against an API that sends none", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ error: { message: "no" } }), { status: 404 }));
    const error = (await hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock }).catch(
      (cause: unknown) => cause
    )) as HiroError;

    expect(error.requestId).toBeUndefined();
    expect(error.toString()).not.toContain("undefined");
  });

  it("carries Retry-After on the limit error the caller has to back off from", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "concurrency_limit_exceeded", message: "Busy." } }), {
        status: 429,
        headers: { "retry-after": "12" },
      })
    );
    const error = (await hiroFetch(
      "/v1/agents",
      {},
      { ...config, fetch: fetchMock, retryDelayMs: 0, maxRetries: 0 }
    ).catch((cause: unknown) => cause)) as HiroError;

    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.retryAfterSeconds).toBe(12);
  });

  it("hands a successful response's request id back to the caller", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200, headers: { "Request-Id": "req_ok" } }));
    const seen: (string | undefined)[] = [];
    await hiroFetch(
      "/v1/agents",
      { onResponse: (meta) => seen.push(meta.requestId) },
      { ...config, fetch: fetchMock }
    );
    expect(seen).toEqual(["req_ok"]);
  });
});

/** 5e: which client sent the call, read from the one place the version is written. */
describe("version metadata", () => {
  it("names the package version on every request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock });
    expect(headersOf(fetchMock)[CLIENT_VERSION_HEADER]).toBe(SDK_VERSION);
  });
});

/** I11: a caller's documented `instanceof HiroError` branch must catch network failures. */
describe("a transport failure", () => {
  it.each([
    ["a connection reset", new TypeError("fetch failed")],
    ["a timeout", new DOMException("The operation was aborted.", "TimeoutError")],
  ])("surfaces as a HiroError: %s", async (_name, cause) => {
    const fetchMock = vi.fn().mockRejectedValue(cause);
    const caught = await hiroFetch("/v1/agents", {}, { ...config, fetch: fetchMock }).catch(
      (error: unknown) => error
    );
    expect(caught).toBeInstanceOf(HiroError);
    expect((caught as HiroError).code).toBe(TRANSPORT_ERROR_CODE);
    expect((caught as HiroError).message).toContain(cause.message);
  });
});
