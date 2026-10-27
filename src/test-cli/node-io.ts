/** The real filesystem, network, processes and console behind `hiro test`. */

import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, relative, sep } from "node:path";
import type { CommandResult, HttpReply, TestIo } from "./protocol";

const MS = 1000;
const IGNORED_DIRS = new Set(["node_modules", "dist", "build", "__pycache__"]);

async function walk(root: string, folder: string, found: string[]): Promise<void> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = `${folder}${sep}${entry.name}`;
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) await walk(root, path, found);
    } else {
      found.push(relative(root, path).split(sep).join("/"));
    }
  }
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutS: number): Promise<HttpReply> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutS * MS),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) as unknown };
  } catch {
    return { status: response.status, body: text };
  }
}

function runCommand(argv: string[], stdin: string, env: Record<string, string>, timeoutS: number): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const [program, ...rest] = argv;
    const child = spawn(program as string, rest, { env: { ...process.env, ...env }, timeout: timeoutS * MS });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (signal) reject(new Error(`stopped by ${signal} (timed out after ${timeoutS} seconds?)`));
      else resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

export const nodeTestIo: TestIo = {
  environ: () => ({ ...process.env }),
  log: (message) => {
    process.stdout.write(`${message}\n`);
  },
  read: (path) => readFile(path, "utf8"),
  write: async (path, source) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source, "utf8");
  },
  isDir: async (path) => {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  },
  listFiles: async (root) => {
    const found: string[] = [];
    await walk(root, root, found);
    return found;
  },
  postJson,
  runCommand,
  sleep: (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * MS)),
  now: () => Date.now() / MS,
};
