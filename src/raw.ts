/**
 * The escape hatch: any endpoint the API serves, whether or not the facade names it.
 *
 * A hand-written facade is always behind the API by at least one release, and a
 * caller who hits that edge should reach for one more method — not for `fetch`, a
 * second copy of the base URL, and their own retry and error handling. Everything
 * here goes through the same transport as the typed surface, so auth, retries,
 * idempotency and `HiroError` mapping behave identically.
 *
 * The path is passed whole (`/v1/...`) rather than assembled, because the point is to
 * reach routes this module has never heard of.
 */

import { HTTP_DELETE, HTTP_GET, HTTP_PATCH, HTTP_POST, HTTP_PUT } from "./constants";
import { hiroFetch, requestOptions, type ClientConfig, type RequestOptions } from "./http";
import type { JsonObject } from "./types";

export type RawBody = JsonObject | JsonObject[] | string | number | boolean | null;

function send<T>(
  config: ClientConfig,
  method: string,
  path: string,
  body?: RawBody,
  options: RequestOptions = {}
): Promise<T> {
  return hiroFetch<T>(
    path,
    {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...requestOptions(options),
    },
    config
  );
}

export function createRaw(config: ClientConfig) {
  return {
    get: <T = JsonObject>(path: string, options: RequestOptions = {}) =>
      send<T>(config, HTTP_GET, path, undefined, options),
    post: <T = JsonObject>(path: string, body?: RawBody, options: RequestOptions = {}) =>
      send<T>(config, HTTP_POST, path, body, options),
    patch: <T = JsonObject>(path: string, body?: RawBody, options: RequestOptions = {}) =>
      send<T>(config, HTTP_PATCH, path, body, options),
    put: <T = JsonObject>(path: string, body?: RawBody, options: RequestOptions = {}) =>
      send<T>(config, HTTP_PUT, path, body, options),
    delete: <T = JsonObject>(path: string, body?: RawBody, options: RequestOptions = {}) =>
      send<T>(config, HTTP_DELETE, path, body, options),
  };
}

export type RawClient = ReturnType<typeof createRaw>;
