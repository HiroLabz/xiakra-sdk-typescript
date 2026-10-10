/** Fetches the workspace manifest that `emitClient` turns into source. */

import { resolveConfig, type ClientOptions } from "../client";
import { MANIFEST_PATH } from "../constants";
import { hiroFetch } from "../http";
import type { Manifest } from "../types";

export function fetchManifest(overrides: ClientOptions = {}): Promise<Manifest> {
  return hiroFetch<Manifest>(MANIFEST_PATH, {}, resolveConfig(overrides));
}
