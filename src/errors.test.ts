import { describe, expect, it } from "vitest";
import {
  AuthError,
  HiroError,
  NotFoundError,
  RateLimitError,
  errorFromHttpResponse,
  errorFromResponse,
  requestIdOf,
} from "./errors";

describe("errorFromResponse", () => {
  it("keeps the API's teaching message rather than a generic one", () => {
    const error = errorFromResponse(422, {
      error: { code: "bad_request", message: "Base URL must be an https:// URL." },
    });
    expect(error.message).toBe("Base URL must be an https:// URL.");
    expect(error.code).toBe("bad_request");
    expect(error.status).toBe(422);
  });

  it("falls back to the status when the body is not our envelope", () => {
    const error = errorFromResponse(500, "<html>oops</html>");
    expect(error).toBeInstanceOf(HiroError);
    expect(error.message).toContain("500");
  });

  it("maps a status onto the class a caller catches", () => {
    expect(errorFromResponse(404, {})).toBeInstanceOf(NotFoundError);
    expect(errorFromResponse(429, {})).toBeInstanceOf(RateLimitError);
    expect(errorFromResponse(401, {})).toBeInstanceOf(AuthError);
    expect(errorFromResponse(403, {})).toBeInstanceOf(AuthError);
  });

  it("names each subclass so a stack trace says which failure it was", () => {
    expect(errorFromResponse(404, {}).name).toBe("NotFoundError");
    expect(errorFromResponse(429, {}).name).toBe("RateLimitError");
  });
});

/**
 * 5d: `details` is where a 422 says which field it rejected, and where a limit error
 * repeats its `Retry-After`. Dropping it left the caller with nothing to act on.
 */
describe("the context a failure carries", () => {
  it("keeps the envelope's details rather than discarding them", () => {
    const error = errorFromResponse(422, {
      error: { code: "bad_request", message: "Invalid input.", details: { issues: ["message"] } },
    });
    expect(error.details).toEqual({ issues: ["message"] });
  });

  it("has no details, not an empty object, when the API sent none", () => {
    expect(errorFromResponse(404, { error: { message: "gone" } }).details).toBeNull();
  });

  it("reads retry_after_seconds out of details when there is no header", () => {
    const error = errorFromResponse(429, {
      error: { code: "concurrency_limit_exceeded", message: "Busy.", details: { retry_after_seconds: 30 } },
    });
    expect(error.retryAfterSeconds).toBe(30);
  });

  it("prefers the Retry-After header the response actually carried", () => {
    const response = new Response(JSON.stringify({ error: { message: "Busy." } }), {
      status: 429,
      headers: { "retry-after": "7", "X-Request-Id": "req_1" },
    });
    const error = errorFromHttpResponse(response, { error: { message: "Busy." } });
    expect(error.retryAfterSeconds).toBe(7);
    expect(error.requestId).toBe("req_1");
  });

  it("puts the status, code and request id in the string a tracker records", () => {
    const error = errorFromResponse(404, { error: { code: "not_found", message: "No such agent." } }, {
      requestId: "req_9",
    });
    expect(error.toString()).toBe("NotFoundError [404 not_found request req_9]: No such agent.");
  });

  it("says nothing about a request id it never got", () => {
    const error = errorFromResponse(500, {});
    expect(error.toString()).toBe("HiroError [500 http_error]: Request failed with status 500");
    expect(error.requestId).toBeUndefined();
  });
});

describe("requestIdOf", () => {
  it.each([
    ["x-request-id", "X-Request-Id"],
    ["the proxy's spelling", "Request-Id"],
    ["any casing", "x-REQUEST-id"],
  ])("reads the header: %s", (_name, header) => {
    expect(requestIdOf(new Headers({ [header]: "req_7" }))).toBe("req_7");
  });

  it("is undefined when no id was sent at all", () => {
    expect(requestIdOf(new Headers())).toBeUndefined();
  });
});
