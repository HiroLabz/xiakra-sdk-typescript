/**
 * The one HTTP call shape `connect()` needs: JSON in, JSON out, a Bearer key and a timeout.
 *
 * Kept apart from the generated client on purpose: these routes take an observe key, never
 * retry a write, and every caller decides what a failure means (a fail mode, a readable
 * string, a warning), so nothing here retries or logs.
 */

import { AUTH_HEADER, AUTH_SCHEME, CONTENT_TYPE_HEADER, JSON_CONTENT_TYPE } from "../constants";

export const REQUEST_TIMEOUT_MS = 10_000;

export type Fetch = typeof globalThis.fetch;

export type Reply = { status: number; headers: Headers; body: unknown };

/** A response with a 4xx or 5xx status, carrying the API's `error.code` and `error.message`. */
export class ConnectHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly detail: string | undefined
  ) {
    super(detail ?? `HTTP ${status}`);
    this.name = "ConnectHttpError";
  }
}

export function errorField(body: unknown, field: "code" | "message"): string | undefined {
  const error = (body as { error?: unknown } | null)?.error;
  if (error === null || typeof error !== "object") return undefined;
  return scalar((error as Record<string, unknown>)[field]);
}

/** `value` as text when it is a string, number or boolean; otherwise `undefined`. */
export function scalar(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

/** What went wrong, without the key or any request content: the API's message, or the error's name. */
export function describeError(error: unknown): string {
  if (error instanceof ConnectHttpError) return error.message;
  return (error as Error | undefined)?.name || "Error";
}

export class Transport {
  private readonly root: string;
  private readonly authorization: string;

  constructor(
    baseUrl: string,
    apiKey: string,
    private readonly fetchImpl: Fetch
  ) {
    this.root = baseUrl.replace(/\/+$/, "");
    this.authorization = `${AUTH_SCHEME} ${apiKey}`;
  }

  /** Send one request. Rejects on a network error; resolves every HTTP status. */
  async send(
    method: string,
    path: string,
    options: { json?: unknown; headers?: Record<string, string> } = {}
  ): Promise<Reply> {
    const headers: Record<string, string> = { [AUTH_HEADER]: this.authorization, ...options.headers };
    if (options.json !== undefined) headers[CONTENT_TYPE_HEADER] = JSON_CONTENT_TYPE;
    const response = await this.fetchImpl(`${this.root}${path}`, {
      method,
      headers,
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let body: unknown = undefined;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = undefined;
      }
    }
    return { status: response.status, headers: response.headers, body };
  }

  /** `send`, rejecting with `ConnectHttpError` on a 4xx or 5xx (or a redirect, which is never followed). */
  async ok(
    method: string,
    path: string,
    options: { json?: unknown; headers?: Record<string, string> } = {}
  ): Promise<Reply> {
    const reply = await this.send(method, path, options);
    if (reply.status >= 300 && reply.status !== 304) {
      throw new ConnectHttpError(reply.status, errorField(reply.body, "code"), errorField(reply.body, "message"));
    }
    return reply;
  }
}

export function segment(value: string): string {
  return encodeURIComponent(value);
}
