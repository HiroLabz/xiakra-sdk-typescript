/**
 * What the SDK knows about the environment it is running in — and the only place it asks.
 *
 * `process` is not a global everywhere JavaScript runs: on Cloudflare Workers without
 * `nodejs_compat` it is undefined, and a bare `process.env.X` is a `ReferenceError` at
 * construction, so the client cannot even be instantiated (stripe-node#2038 is the same
 * bug). Every read goes through {@link readEnv}, which answers `undefined` instead.
 */

import {
  CLIENT_LANG_HEADER,
  CLIENT_RUNTIME_HEADER,
  CLIENT_VERSION_HEADER,
  RUNTIME_BROWSER,
  RUNTIME_NODE,
  RUNTIME_UNKNOWN,
  SDK_LANGUAGE,
  SDK_PRODUCT,
  SDK_VERSION,
  USER_AGENT_HEADER,
} from "./constants";

type ProcessLike = { env?: Record<string, string | undefined>; versions?: { node?: string } };

/** `process` as this runtime actually has it: possibly absent, possibly a stub. */
function processOf(): ProcessLike | undefined {
  return typeof process === "undefined" ? undefined : process;
}

/** One environment variable, or `undefined` where there is no environment to read. */
export function readEnv(name: string): string | undefined {
  return processOf()?.env?.[name];
}

/**
 * Whether `User-Agent` can be set at all.
 *
 * It is a forbidden header name in browsers and workers: `fetch` drops it and logs a
 * warning, which on a chatty page is a warning per request. `self` is defined in every
 * such environment and in none of the server ones, so the header is simply not sent there.
 */
function canSetUserAgent(): boolean {
  return typeof self === "undefined" && typeof document === "undefined";
}

function runtimeName(): string {
  if (processOf()?.versions?.node !== undefined) return RUNTIME_NODE;
  if (typeof document !== "undefined") return RUNTIME_BROWSER;
  return RUNTIME_UNKNOWN;
}

/** What every request tells the API about the client that sent it. */
export function versionHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    [CLIENT_LANG_HEADER]: SDK_LANGUAGE,
    [CLIENT_VERSION_HEADER]: SDK_VERSION,
    [CLIENT_RUNTIME_HEADER]: runtimeName(),
  };
  if (canSetUserAgent()) headers[USER_AGENT_HEADER] = `${SDK_PRODUCT}/${SDK_VERSION}`;
  return headers;
}
