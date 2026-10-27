#!/usr/bin/env node
/**
 * The `hiro` console script: `generate` and `test`.
 *
 * `hiro generate` writes the typed client for this workspace; `--check` exits non-zero when
 * the committed client differs from what the workspace would produce now, so CI catches a
 * stale client before runtime does. `hiro test` runs `.agenttest.yaml` files against an
 * agent, hosted on Hiro or running anywhere else, and exits non-zero when one fails.
 */

import { readFile, writeFile } from "node:fs/promises";
import { fetchManifest } from "./generate/manifest";
import { runGenerate } from "./generate/run";
import { nodeTestIo } from "./test-cli/node-io";
import { TEST, runTestCli } from "./test-cli/run";

const argv = process.argv.slice(2);

const code =
  argv[0] === TEST
    ? await runTestCli(argv, nodeTestIo)
    : await runGenerate(argv, {
        fetchManifest: () => fetchManifest(),
        read: (path) => readFile(path, "utf8"),
        write: (path, source) => writeFile(path, source, "utf8"),
        log: (message) => {
          process.stdout.write(`${message}\n`);
        },
      });

process.exitCode = code;
