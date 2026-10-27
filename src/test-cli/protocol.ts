/** What `hiro test` touches outside itself, besides the Hiro API. */

import type { FetchLike } from "../http";

/** An agent endpoint's answer: its status and body (JSON when it parsed, else text). */
export type HttpReply = { status: number; body: unknown };

export type CommandResult = { code: number; stdout: string; stderr: string };

export type TestIo = {
  environ: () => Record<string, string | undefined>;
  log: (message: string) => void;
  read: (path: string) => Promise<string>;
  write: (path: string, source: string) => Promise<void>;
  isDir: (path: string) => Promise<boolean>;
  /** Every file under `root` as a relative `/` path. */
  listFiles: (root: string) => Promise<string[]>;
  /** POST `body` as JSON to an agent under test; a network failure rejects. */
  postJson: (url: string, headers: Record<string, string>, body: unknown, timeoutS: number) => Promise<HttpReply>;
  /** Run an agent under test once; a missing program or a timeout rejects. */
  runCommand: (argv: string[], stdin: string, env: Record<string, string>, timeoutS: number) => Promise<CommandResult>;
  sleep: (seconds: number) => Promise<void>;
  /** Seconds since the epoch. */
  now: () => number;
  /** How the Hiro API is reached; the global `fetch` when absent. */
  fetch?: FetchLike;
};
