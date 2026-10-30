/**
 * Where requests go: only ever a host the caller named.
 *
 * The SDK used to fall back to a built-in host when neither `baseUrl` nor `HIRO_API_BASE`
 * was set. The first default, `api.hiro.ai`, is a live server that is not hiro-ai's, so an
 * unconfigured client sent a workspace key to it; the next one did not resolve at all
 * (ClickUp 14ze67xdcdc). There is no host every caller can be trusted to mean, so there is
 * no default: an unset base is refused before any request is built, which is before any
 * credential can leave the process. Mirrors `hiro_ai.base_url` in the Python SDK.
 */

import { API_BASE_ENV } from "./constants";

export const MISSING_BASE_MESSAGE =
  `No API host. Set ${API_BASE_ENV} to your hiro-ai API root (for example ` +
  "https://api.example.com), or pass { baseUrl }. There is no default host, so your key " +
  "is never sent anywhere you did not name.";

/** Thrown when no API host was configured. */
export class MissingBaseUrlError extends Error {
  constructor() {
    super(MISSING_BASE_MESSAGE);
    this.name = "MissingBaseUrlError";
  }
}

/** The first candidate that is set and not blank, trimmed; `undefined` when none is. */
export function configuredBaseUrl(...candidates: (string | undefined)[]): string | undefined {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/** `configuredBaseUrl`, refusing with `MissingBaseUrlError` when unset. */
export function requireBaseUrl(...candidates: (string | undefined)[]): string {
  const base = configuredBaseUrl(...candidates);
  if (base === undefined) throw new MissingBaseUrlError();
  return base;
}
