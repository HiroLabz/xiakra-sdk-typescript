/**
 * The one place a request is made: auth, retries and error mapping.
 *
 * Retries only the statuses the API declares transient, honours `Retry-After`
 * when present so a 429 backs off by the server's clock rather than ours, and
 * only replays a request that cannot duplicate a side effect: a read, or a write
 * to one of the routes that replay a stored result for a repeated `Idempotency-Key`
 * (invoke, resume, extract and workflow execute). Retrying a bare write to any other
 * route would run — and bill — it twice.
 */

import { deadline, type Deadline } from "./abort";
import {
  ACCEPT_HEADER,
  AGENT_SELECTOR_HEADER,
  AUTH_HEADER,
  AUTH_SCHEME,
  CLIENT_LANG_HEADER,
  CLIENT_RUNTIME_HEADER,
  CLIENT_VERSION_HEADER,
  CONTENT_TYPE_HEADER,
  HTTP_GET,
  IDEMPOTENCY_HEADER,
  IDEMPOTENT_PATHS,
  JSON_CONTENT_TYPE,
  MAX_RETRIES,
  MAX_RETRY_DELAY_MS,
  NO_CONTENT_STATUS,
  QUERY_SEPARATOR,
  REPLAYABLE_METHODS,
  REQUEST_TIMEOUT_MS,
  RETRY_AFTER_HEADER,
  RETRY_BASE_DELAY_MS,
  RETRYABLE_STATUSES,
  STORE_FIELD,
  TRANSPORT_ERROR_CODE,
  TRANSPORT_ERROR_STATUS,
  USER_AGENT_HEADER,
  WORKFLOW_EXECUTE_PATTERN,
} from "./constants";
import {
  errorFromHttpResponse,
  errorFromResponse,
  requestIdOf,
  type HiroError,
} from "./errors";
import { versionHeaders } from "./runtime";

export type FetchLike = typeof globalThis.fetch;

export type ClientConfig = {
  apiKey: string;
  baseUrl: string;
  /** The product slug the API key is issued for; `/invoke` 403s when it disagrees. */
  product: string;
  fetch?: FetchLike;
  retryDelayMs?: number;
  timeoutMs?: number;
  /** The gap between stream frames this client tolerates before giving up. */
  streamIdleTimeoutMs?: number;
  maxRetries?: number;
  /** Sent on every request this config makes, under the SDK's own headers. */
  headers?: Record<string, string>;
};

/**
 * A copy of the config whose `apiKey` is readable but neither enumerable nor printable.
 *
 * An enumerable key shows in `util.inspect`, `console.log`, `JSON.stringify` and a spread
 * copy. A non-enumerable data property still shows under `showHidden`, which `%o` uses, so
 * the key sits behind an accessor: inspection prints `[Getter/Setter]`, never the value.
 * Every config the SDK builds goes through here.
 */
export function hideApiKey(config: ClientConfig): ClientConfig {
  const { apiKey: initial, ...rest } = config;
  let apiKey = initial;
  return Object.defineProperty(rest, "apiKey", {
    get: () => apiKey,
    set: (value: string) => {
      apiKey = value;
    },
    enumerable: false,
    configurable: true,
  }) as ClientConfig;
}

/** What a response carried beside its body, for a caller that logs request ids. */
export type ResponseMeta = { status: number; requestId: string | undefined };

/** The transport knobs any one call may set, whatever facade method it goes through. */
export type RequestOptions = {
  /**
   * This call's timeout, overriding the client's.
   *
   * A 90-second document extraction and a two-second `get` cannot share one number,
   * and the client default has to be generous enough for the slowest call otherwise.
   */
  timeoutMs?: number;
  /** The caller's own cancellation; composed with the timeout, never replaced by it. */
  signal?: AbortSignal | null;
  /** Called once a response arrives — the request id is the id support asks for. */
  onResponse?: (meta: ResponseMeta) => void;
};

/** `RequestInit` plus the SDK's own per-call knobs. */
export type HiroRequestInit = RequestInit & Omit<RequestOptions, "signal">;

/** Only the transport knobs, lifted off an options bag that also carries request fields. */
export function requestOptions(options: RequestOptions): RequestOptions {
  return {
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    onResponse: options.onResponse,
  };
}

/**
 * The casing the API uses for the headers this SDK sets.
 *
 * `fetch` treats header names case-insensitively but a plain object does not, so
 * a caller passing `idempotency-key` beside the SDK's `Idempotency-Key` would send
 * both and Node would join them with a comma — a key that matches nothing on replay.
 */
const CANONICAL_HEADERS: ReadonlyMap<string, string> = new Map(
  [
    AGENT_SELECTOR_HEADER,
    AUTH_HEADER,
    CONTENT_TYPE_HEADER,
    ACCEPT_HEADER,
    IDEMPOTENCY_HEADER,
    RETRY_AFTER_HEADER,
    USER_AGENT_HEADER,
    CLIENT_LANG_HEADER,
    CLIENT_VERSION_HEADER,
    CLIENT_RUNTIME_HEADER,
  ].map((name) => [name.toLowerCase(), name] as const)
);

/** Wait out the backoff — but not past the point where the caller stopped waiting. */
const sleep = (ms: number, signal?: AbortSignal | null): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

/** One header name per logical header, whatever casing each source used. */
export function mergeHeaders(
  ...sources: (Record<string, string> | undefined)[]
): Record<string, string> {
  const merged = new Map<string, [string, string]>();
  for (const source of sources) {
    for (const [name, value] of Object.entries(source ?? {})) {
      const lower = name.toLowerCase();
      const canonical = CANONICAL_HEADERS.get(lower) ?? merged.get(lower)?.[0] ?? name;
      merged.set(lower, [canonical, value]);
    }
  }
  return Object.fromEntries(merged.values());
}

export function authHeaders(config: ClientConfig, accept: string): Record<string, string> {
  return mergeHeaders(
    {
      [CONTENT_TYPE_HEADER]: JSON_CONTENT_TYPE,
      [ACCEPT_HEADER]: accept,
      [AUTH_HEADER]: `${AUTH_SCHEME} ${config.apiKey}`,
    },
    config.headers
  );
}

/**
 * The same config, naming `agentId` on every request made through it.
 *
 * Stamped on the config rather than on the handful of calls that need it because the
 * routes that read it are not the routes a caller thinks of as "runs": a multipart
 * `/v1/documents/extract` has no JSON body to carry a selector, and `fill` posts a body
 * the API never looks for one in. Off the API's allowlist the header is ignored, so
 * carrying it everywhere costs nothing and forgetting it costs the wrong agent's config
 * and the wrong agent's bill.
 */
export function agentConfig(config: ClientConfig, agentId: string): ClientConfig {
  return hideApiKey({
    ...config,
    apiKey: config.apiKey,
    headers: mergeHeaders(config.headers, { [AGENT_SELECTOR_HEADER]: agentId }),
  });
}

/** The `Idempotency-Key` header for a caller-supplied key, or none. */
export function keyHeaders(key: string | undefined): Record<string, string> {
  return key === undefined ? {} : { [IDEMPOTENCY_HEADER]: key };
}

/** A path without its query string, which is what the allowlist is keyed by. */
export function routeOf(path: string): string {
  const query = path.indexOf(QUERY_SEPARATOR);
  return query === -1 ? path : path.slice(0, query);
}

/** Whether the SDK may stamp and replay writes to this route on `Idempotency-Key`. */
export function honoursIdempotency(path: string): boolean {
  const route = routeOf(path);
  return IDEMPOTENT_PATHS.has(route) || WORKFLOW_EXECUTE_PATTERN.test(route);
}

/** Whether re-sending this request cannot duplicate a side effect. */
export function isReplayable(
  method: string,
  path: string,
  headers: Record<string, string>
): boolean {
  if (REPLAYABLE_METHODS.has(method.toUpperCase())) return true;
  return honoursIdempotency(path) && (headers[IDEMPOTENCY_HEADER] ?? "") !== "";
}

/**
 * Whether this body carries its own content type.
 *
 * `FormData` is serialized by `fetch` with a generated boundary, and the boundary
 * only reaches the server through the `Content-Type` it writes — so keeping the
 * SDK's `application/json` on a multipart upload makes every field unparseable.
 */
function bodySetsContentType(body: BodyInit | null | undefined): boolean {
  return typeof FormData !== "undefined" && body instanceof FormData;
}

/** Whether the body asks the API to store nothing, so a replay key would be refused. */
function keepsNothing(body: BodyInit | null | undefined): boolean {
  if (typeof body !== "string") return false;
  try {
    const parsed: unknown = JSON.parse(body);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as Record<string, unknown>)[STORE_FIELD] === false
    );
  } catch {
    return false;
  }
}

/**
 * The headers one logical call sends, including its idempotency key.
 *
 * Generated once here rather than inside the retry loop: a fresh key per attempt
 * would make every retry a new logical request, which is exactly what the header
 * exists to prevent. A `store: false` run gets no automatic key, because the API
 * refuses one there; it is then not replayed, which loses nothing since the run kept
 * nothing. A key the caller passes is still sent, so that mistake fails loudly.
 */
function callHeaders(
  init: RequestInit,
  config: ClientConfig,
  method: string,
  path: string
): Record<string, string> {
  const headers = mergeHeaders(
    versionHeaders(),
    authHeaders(config, JSON_CONTENT_TYPE),
    init.headers as Record<string, string> | undefined
  );
  if (bodySetsContentType(init.body)) delete headers[CONTENT_TYPE_HEADER];
  const stampable =
    !REPLAYABLE_METHODS.has(method) && honoursIdempotency(path) && !keepsNothing(init.body);
  if (stampable && (headers[IDEMPOTENCY_HEADER] ?? "") === "") {
    headers[IDEMPOTENCY_HEADER] = globalThis.crypto.randomUUID();
  }
  return headers;
}

function retryDelay(response: Response, attempt: number, base: number): number {
  const header = response.headers.get(RETRY_AFTER_HEADER);
  const seconds = header === null ? Number.NaN : Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  return Math.min(base * 2 ** attempt, MAX_RETRY_DELAY_MS);
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export function requestUrl(config: ClientConfig, path: string): string {
  return `${config.baseUrl.replace(/\/+$/, "")}${path}`;
}

/**
 * A connection reset, DNS failure or timeout as the SDK's own error type.
 *
 * `fetch` rejects with a bare `TypeError` and `AbortSignal.timeout` with a
 * `DOMException`, neither of which a caller's `instanceof HiroError` branch sees.
 */
export function transportError(cause: unknown): HiroError {
  const message = cause instanceof Error ? cause.message : String(cause);
  return errorFromResponse(TRANSPORT_ERROR_STATUS, {
    error: { code: TRANSPORT_ERROR_CODE, message },
  });
}

/**
 * One attempt, under one deadline.
 *
 * `clock.signal` replaces whatever `init` carried because the caller's own signal is
 * already folded into it — overwriting it with the timeout alone is how a caller's
 * cancellation gets silently discarded. A signal that fired before the call is made
 * short-circuits: there is no point opening a connection nobody is waiting on.
 */
export async function sendRequest(
  doFetch: FetchLike,
  url: string,
  init: RequestInit,
  clock?: Deadline
): Promise<Response> {
  const already = clock?.abortError();
  if (already !== undefined) throw already;
  try {
    return await doFetch(url, clock === undefined ? init : { ...init, signal: clock.signal });
  } catch (cause) {
    throw clock?.abortError() ?? transportError(cause);
  }
}

export async function hiroFetch<T>(
  path: string,
  init: HiroRequestInit,
  config: ClientConfig
): Promise<T> {
  const doFetch = config.fetch ?? globalThis.fetch;
  const base = config.retryDelayMs ?? RETRY_BASE_DELAY_MS;
  const budget = config.maxRetries ?? MAX_RETRIES;
  const { timeoutMs, onResponse, ...rest } = init;
  const method = (rest.method ?? HTTP_GET).toUpperCase();
  const headers = callHeaders(rest, config, method, path);
  const replayable = isReplayable(method, path, headers);
  const timeout = timeoutMs ?? config.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const url = requestUrl(config, path);

  for (let attempt = 0; attempt <= budget; attempt += 1) {
    const clock = deadline(timeout, rest.signal);
    try {
      const response = await sendRequest(doFetch, url, { ...rest, headers }, clock);
      if (!response.ok) {
        const again = replayable && RETRYABLE_STATUSES.has(response.status) && attempt < budget;
        if (!again) throw errorFromHttpResponse(response, await parseBody(response));
        clock.release();
        await sleep(retryDelay(response, attempt, base), rest.signal);
        continue;
      }
      onResponse?.({ status: response.status, requestId: requestIdOf(response.headers) });
      if (response.status === NO_CONTENT_STATUS) return undefined as T;
      return (await parseBody(response)) as T;
    } finally {
      clock.release();
    }
  }

  throw errorFromResponse(TRANSPORT_ERROR_STATUS, null);
}
