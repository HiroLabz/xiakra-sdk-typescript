/**
 * Typed errors carrying the API's own message, and the context a bug report needs.
 *
 * The backend returns one `{ error: { code, message, details } }` envelope whose message
 * is written to tell a caller what to do next. That string is the most useful
 * thing an AI coding tool sees when it gets a call wrong, so it is preserved
 * verbatim rather than replaced with a generic status text. `details` carries the 422
 * field list and a limit error's `retry_after_seconds`, and `x-request-id` is what
 * support looks a failure up by — so all three ride along rather than being dropped.
 */

import {
  ABORT_ERROR_CODE,
  REQUEST_ID_HEADERS,
  RETRY_AFTER_DETAIL,
  RETRY_AFTER_HEADER,
  TIMEOUT_ERROR_CODE,
  TRANSPORT_ERROR_STATUS,
} from "./constants";

/** `ErrorBody.details` — free-form by design; the API decides what a failure explains. */
export type ErrorDetails = Record<string, unknown>;

/** Everything about a failure that is not its code or its message. */
export type ErrorContext = {
  details?: ErrorDetails | null;
  requestId?: string;
  retryAfterSeconds?: number;
};

export class HiroError extends Error {
  readonly status: number;
  readonly code: string;
  /** The API's `error.details`: which field a 422 rejected, why a limit fired. */
  readonly details: ErrorDetails | null;
  /** `undefined` against an API or proxy that sends no request id. */
  readonly requestId: string | undefined;
  /** From the `Retry-After` header, or the same number repeated inside `details`. */
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code: string, message: string, context: ErrorContext = {}) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = code;
    this.details = context.details ?? null;
    this.requestId = context.requestId;
    this.retryAfterSeconds = context.retryAfterSeconds;
  }

  /**
   * The line that lands in the caller's error tracker.
   *
   * `message` stays the API's own text, because a caller may show it to a user;
   * the status, code and request id needed to trace the call are added here instead.
   */
  override toString(): string {
    const id = this.requestId === undefined ? "" : ` request ${this.requestId}`;
    return `${this.name} [${this.status} ${this.code}${id}]: ${this.message}`;
  }
}

export class NotFoundError extends HiroError {}
export class RateLimitError extends HiroError {}
export class AuthError extends HiroError {}
export class ValidationError extends HiroError {}
export class PaymentRequiredError extends HiroError {}

const DEFAULT_CODE = "http_error";

/**
 * What the API answers for the mistakes the SDK is able to catch first.
 *
 * Both pre-flight errors below carry it so that code already handling the server's
 * refusal handles the local one unchanged.
 */
const BAD_REQUEST_STATUS = 422;
const BAD_REQUEST_CODE = "bad_request";

/**
 * Raised before the request when an isolated agent was given no end user.
 *
 * The API answers 422 for the same mistake, so this extends `ValidationError` and
 * carries that status: a caller already handling the server's refusal handles this
 * one unchanged, and the failure surfaces where the bug is rather than after the
 * run has already written to the wrong partition.
 */
export class IsolationError extends ValidationError {
  constructor(message: string) {
    super(BAD_REQUEST_STATUS, BAD_REQUEST_CODE, message);
  }
}

/**
 * Thrown by `stream.stop()` before the stream's `status` frame has been read.
 *
 * The run id a stop is addressed by arrives on that frame, so there is nothing to stop
 * until at least one event has been pulled from the stream.
 */
export class StreamNotStartedError extends ValidationError {
  constructor(message: string) {
    super(BAD_REQUEST_STATUS, BAD_REQUEST_CODE, message);
  }
}

/**
 * Raised before the request when an agent was addressed by something not an id.
 *
 * The API refuses the same value, but names `X-Hiro-Agent-Id` doing so — a header the
 * caller never wrote and has no way to act on. Throwing here puts the failure on the
 * line that named the agent and lets the message talk about the argument instead.
 */
export class AgentIdError extends ValidationError {
  constructor(message: string) {
    super(BAD_REQUEST_STATUS, BAD_REQUEST_CODE, message);
  }
}

/** The SDK's own clock ran out before the response arrived. */
export class TimeoutError extends HiroError {
  constructor(timeoutMs: number) {
    super(TRANSPORT_ERROR_STATUS, TIMEOUT_ERROR_CODE, `Request timed out after ${timeoutMs}ms.`);
  }
}

/**
 * The caller's own `AbortSignal` fired.
 *
 * Distinct from {@link TimeoutError} on purpose: a component that unmounted mid-request
 * cancelled it, and reporting that as a timeout sends whoever reads the logs after a
 * latency problem that does not exist.
 */
export class AbortError extends HiroError {
  constructor() {
    super(TRANSPORT_ERROR_STATUS, ABORT_ERROR_CODE, "Request cancelled by the caller.");
  }
}

const BY_STATUS: Record<number, typeof HiroError> = {
  401: AuthError,
  402: PaymentRequiredError,
  403: AuthError,
  404: NotFoundError,
  422: ValidationError,
  429: RateLimitError,
};

type Envelope = { error?: { code?: string; message?: string; details?: ErrorDetails | null } };

function envelopeOf(body: unknown): Envelope {
  if (typeof body !== "object" || body === null) return {};
  return body;
}

function secondsOf(value: unknown): number | undefined {
  const seconds = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  return Number.isFinite(seconds) ? seconds : undefined;
}

/** `x-request-id`, however this deployment spells it; `undefined` when it sends none. */
export function requestIdOf(headers: Headers): string | undefined {
  for (const name of REQUEST_ID_HEADERS) {
    const value = headers.get(name);
    if (value !== null && value !== "") return value;
  }
  return undefined;
}

export function errorFromResponse(
  status: number,
  body: unknown,
  context: ErrorContext = {}
): HiroError {
  const envelope = envelopeOf(body).error;
  const details = envelope?.details ?? context.details ?? null;
  const Constructor = BY_STATUS[status] ?? HiroError;
  return new Constructor(
    status,
    envelope?.code ?? DEFAULT_CODE,
    envelope?.message ?? `Request failed with status ${status}`,
    {
      details,
      requestId: context.requestId,
      retryAfterSeconds: context.retryAfterSeconds ?? secondsOf(details?.[RETRY_AFTER_DETAIL]),
    }
  );
}

/** The same error, plus what only the response's headers know. */
export function errorFromHttpResponse(response: Response, body: unknown): HiroError {
  return errorFromResponse(response.status, body, {
    requestId: requestIdOf(response.headers),
    retryAfterSeconds: secondsOf(response.headers.get(RETRY_AFTER_HEADER)),
  });
}
