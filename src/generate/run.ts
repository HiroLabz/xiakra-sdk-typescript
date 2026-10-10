/**
 * `hiro generate` without the process: argv in, exit code out.
 *
 * The filesystem, the network and the console arrive as `GenerateIo` so the
 * whole command — including the `--check` comparison CI depends on — is testable
 * without touching any of them.
 */

import { GENERATED_CLIENT_PATH } from "../constants";
import { HiroError } from "../errors";
import type { Manifest } from "../types";
import { DuplicateIdentifierError, emitClient } from "./emit-client";

export const USAGE = "usage: hiro generate [--check] [--out <path>]";

const GENERATE = "generate";
const OUT_FLAG = "--out";
const CHECK_FLAG = "--check";

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

export type GenerateArgs = { command: string; out: string; check: boolean };

export type GenerateIo = {
  fetchManifest: () => Promise<Manifest>;
  read: (path: string) => Promise<string>;
  write: (path: string, source: string) => Promise<void>;
  log: (message: string) => void;
};

export function parseArgs(argv: string[]): GenerateArgs {
  const outIndex = argv.indexOf(OUT_FLAG);
  if (outIndex !== -1 && argv[outIndex + 1] === undefined) {
    throw new Error(`${OUT_FLAG} needs a path. ${USAGE}`);
  }
  return {
    command: argv[0] ?? "",
    out: outIndex === -1 ? GENERATED_CLIENT_PATH : (argv[outIndex + 1] as string),
    check: argv.includes(CHECK_FLAG),
  };
}

function describe(error: unknown): string {
  if (error instanceof DuplicateIdentifierError || error instanceof HiroError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export async function runGenerate(argv: string[], io: GenerateIo): Promise<number> {
  let args: GenerateArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    io.log(describe(error));
    return EXIT_USAGE;
  }
  if (args.command !== GENERATE) {
    io.log(USAGE);
    return EXIT_USAGE;
  }

  let source: string;
  try {
    source = emitClient(await io.fetchManifest());
  } catch (error) {
    io.log(describe(error));
    return EXIT_FAILED;
  }

  if (args.check) {
    const existing = await io.read(args.out).catch(() => "");
    if (existing !== source) {
      io.log(`${args.out} is out of date. Run: hiro ${GENERATE}`);
      return EXIT_FAILED;
    }
    io.log(`${args.out} is up to date.`);
    return EXIT_OK;
  }

  await io.write(args.out, source);
  io.log(`Wrote ${args.out}`);
  return EXIT_OK;
}
