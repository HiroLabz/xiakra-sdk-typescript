/**
 * The plumbing every resource namespace shares.
 *
 * Split out so a new capability group costs one small module rather than another
 * hundred lines in a file nobody can hold in their head. Every interpolated segment
 * is percent-encoded: an id is caller-supplied, and a `../` or a bare `?` in one
 * would otherwise address a different route entirely.
 */

import {
  HTTP_DELETE,
  HTTP_PATCH,
  HTTP_POST,
  HTTP_PUT,
  LIMIT_PARAM,
  OFFSET_PARAM,
  QUERY_SEPARATOR,
} from "../constants";
import type { HiroRequestInit } from "../http";

export type Call = <T>(path: string, init?: HiroRequestInit) => Promise<T>;

export type MemoryKind = "fact" | "document";
/** `user` is the caller's own id for an end user, never a Hiro row id. */
export type MemoryOptions = { user?: string; kind?: MemoryKind };
export type SearchOptions = { user?: string; limit?: number };
/** Every collection the API paginates; page 2 is `{ offset: limit }`. */
export type PageOptions = { limit?: number; offset?: number };
/** A `transcript` is distilled into the principal's memory as the thread closes. */
export type CloseThreadOptions = { transcript?: string };
export type LimitOptions = { limit?: number };
/** `GET /v1/agents/{id}/usage` and `/v1/instances/{id}/usage` window their totals. */
export type UsageOptions = { since?: string };

export type QueryValue = string | number | boolean | undefined;

/**
 * A body-less write, for the routes that declare no request model.
 *
 * Sending `{}` where FastAPI declared no body parameter is harmless, but sending
 * nothing where it declared a required one is a 422 — so the two cases stay distinct
 * and each call site picks the one its route actually wants.
 */
const write =
  (method: string) =>
  (body?: unknown): RequestInit =>
    body === undefined
      ? { method }
      : { method, body: JSON.stringify(body) };

export const post = write(HTTP_POST);
export const patch = write(HTTP_PATCH);
export const put = write(HTTP_PUT);
export const remove = write(HTTP_DELETE);

export function query(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const rendered = search.toString();
  return rendered === "" ? "" : `${QUERY_SEPARATOR}${rendered}`;
}

export function page(options: PageOptions): string {
  return query({ [LIMIT_PARAM]: options.limit, [OFFSET_PARAM]: options.offset });
}

/** One path segment, safe to interpolate whatever the caller passed. */
export function segment(value: string): string {
  return encodeURIComponent(value);
}
