#!/usr/bin/env node
/**
 * `hiro generate` — writes the typed client for this workspace.
 *
 * `--check` exits non-zero when the committed client differs from what the
 * workspace would produce now, so CI catches a stale client before runtime does.
 */

import { readFile, writeFile } from "node:fs/promises";
import { fetchManifest } from "./generate/manifest";
import { runGenerate } from "./generate/run";

const code = await runGenerate(process.argv.slice(2), {
  fetchManifest: () => fetchManifest(),
  read: (path) => readFile(path, "utf8"),
  write: (path, source) => writeFile(path, source, "utf8"),
  log: (message) => {
    process.stdout.write(`${message}\n`);
  },
});

process.exitCode = code;
