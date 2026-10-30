/**
 * `hiro test run | validate` without the process: argv in, exit code out.
 *
 * Every test file is checked by the API's own validator, so the CLI never parses a test
 * differently from the console. `run` then saves each file on the agent (a test with the same
 * name is updated, otherwise one is created) and runs it:
 *
 * - `--driver hiro` starts an ordinary hosted run and waits for it;
 * - `openai` / `http` / `command` open an external run and play it: Hiro hands back each turn,
 *   the driver sends it to the agent, the reply goes back, until Hiro says the run is over.
 *   Hiro does all the judging.
 *
 * Exit 0 when every test passed (flaky counts as passing), 1 when one failed or errored, 2 for
 * a bad command line, a missing key or agent, or an invalid test file. The twin of the Python
 * SDK's `hiro_ai.test_cli.run`.
 */

import { createClient } from "../client";
import { MISSING_BASE_MESSAGE, configuredBaseUrl } from "../base-url";
import { API_BASE_ENV, API_KEY_ENV, DEFAULT_PRODUCT, PRODUCT_ENV } from "../constants";
import { HiroError } from "../errors";
import type { RawClient } from "../raw";
import type { JsonObject } from "../types";
import { DEFAULT_TIMEOUT_S, DRIVER_HIRO, RUN, TEST, USAGE, driverOf, parseArgs, secondsOf, type TestArgs } from "./args";
import { buildDriver, type Driver, type NextTurn } from "./drivers";
import type { TestIo } from "./protocol";
import { consoleLines, ctrfJson, junitXml, passed, type Outcome, type RunDetail } from "./report";

export { TEST, USAGE };
export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

export const AGENT_ENV = "HIRO_AGENT_ID";
const CONSOLE_ENV = "HIRO_CONSOLE_URL";
const DEFAULT_CONSOLE_URL = "https://console.hiro.ai";
const API_HOST_PREFIX = "api.";
const CONSOLE_HOST_PREFIX = "console.";
const SUFFIXES = [".agenttest.yaml", ".agenttest.yml"];
const POLL_SECONDS = 2;
const FINISHED = new Set(["pass", "flaky", "fail", "error"]);
const MISSING_KEY = `Set ${API_KEY_ENV} to an API key that may manage agents (create one under Settings > API keys in the console).`;
const MISSING_AGENT = `Name the agent to test with --agent ID or ${AGENT_ENV}.`;
const NO_FILES = "No test files found. Test files end in .agenttest.yaml or .agenttest.yml.";
const QUALITY_PATH = "/console/agents/{agent}?tab=quality&check=tests";

type TestFile = { path: string; name: string; source: string; tags: string[] };
type Validation = { valid?: boolean; errors?: { path: string; message: string; line?: number | null }[]; spec?: { test?: string; tags?: string[] } | null };
type ExternalRun = { run: { id: string }; next: NextTurn | null };

function joinPath(root: string, name: string): string {
  return `${root.replace(/\/+$/, "")}/${name}`;
}

/** Every test file named, or found under a named folder, in a stable order. */
export async function testFiles(paths: string[], io: TestIo): Promise<string[]> {
  const found: string[] = [];
  for (const path of paths) {
    if (!(await io.isDir(path))) {
      found.push(path);
      continue;
    }
    const names = (await io.listFiles(path)).filter((name) => SUFFIXES.some((suffix) => name.endsWith(suffix)));
    found.push(...names.sort().map((name) => joinPath(path, name)));
  }
  return [...new Set(found)];
}

function consoleUrl(environ: Record<string, string | undefined>, baseUrl: string): string {
  const configured = (environ[CONSOLE_ENV] ?? "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  try {
    const url = new URL(baseUrl);
    if (url.hostname.startsWith(API_HOST_PREFIX)) {
      return `${url.protocol}//${CONSOLE_HOST_PREFIX}${url.host.slice(API_HOST_PREFIX.length)}`;
    }
  } catch {
    return DEFAULT_CONSOLE_URL;
  }
  return DEFAULT_CONSOLE_URL;
}

function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class Session {
  readonly base: string;

  constructor(readonly raw: RawClient, agent: string) {
    this.base = `/v1/agents/${agent}`;
  }

  validate(source: string): Promise<Validation> {
    return this.raw.post<Validation>(`${this.base}/agent-tests:validate`, { source });
  }

  async testsByName(): Promise<Map<string, string>> {
    const listed = await this.raw.get<{ id: string; name: string }[]>(`${this.base}/agent-tests`);
    return new Map(listed.map((test) => [test.name, test.id]));
  }

  async save(existing: string | undefined, source: string): Promise<string> {
    if (existing === undefined) {
      return (await this.raw.post<{ id: string }>(`${this.base}/agent-tests`, { source })).id;
    }
    await this.raw.put(`${this.base}/agent-tests/${existing}`, { source });
    return existing;
  }

  runDetail(runId: string): Promise<RunDetail> {
    return this.raw.get<RunDetail>(`${this.base}/agent-test-runs/${runId}`);
  }
}

async function validated(session: Session, files: string[], io: TestIo): Promise<TestFile[]> {
  const good: TestFile[] = [];
  for (const path of files) {
    const source = await io.read(path);
    const result = await session.validate(source);
    if (result.valid) {
      good.push({ path, name: result.spec?.test ?? path, source, tags: result.spec?.tags ?? [] });
      continue;
    }
    io.log(`${path} is not a valid test:`);
    for (const issue of result.errors ?? []) {
      io.log(`  ${issue.path}${issue.line ? ` (line ${issue.line})` : ""}: ${issue.message}`);
    }
  }
  return good;
}

async function hosted(session: Session, testId: string, args: TestArgs, io: TestIo): Promise<RunDetail> {
  const started = await session.raw.post<{ id: string }>(`${session.base}/agent-tests/${testId}/runs`);
  const limit = secondsOf(args, "--timeout", DEFAULT_TIMEOUT_S);
  const deadline = io.now() + limit;
  let detail = await session.runDetail(started.id);
  while (!FINISHED.has(detail.status ?? "")) {
    if (io.now() > deadline) throw new Error(`The run did not finish within ${limit} seconds.`);
    await io.sleep(POLL_SECONDS);
    detail = await session.runDetail(started.id);
  }
  return detail;
}

async function external(session: Session, testId: string, driver: Driver): Promise<RunDetail> {
  let response = await session.raw.post<ExternalRun>(`${session.base}/agent-tests/${testId}/runs:external`);
  const runId = response.run.id;
  while (response.next !== null) {
    const turn = response.next;
    const answer = await driver.answer(turn, runId);
    const body = { trial: turn.trial, attempt: turn.attempt, turn: turn.turn, ...answer } as unknown as JsonObject;
    response = await session.raw.post<ExternalRun>(`${session.base}/agent-test-runs/${runId}/turns`, body);
  }
  return session.runDetail(runId);
}

async function runAll(args: TestArgs, io: TestIo, session: Session, agent: string, baseUrl: string): Promise<number> {
  const driver = driverOf(args) === DRIVER_HIRO ? null : buildDriver(args, io);
  const files = await testFiles(args.paths, io);
  if (files.length === 0) {
    io.log(NO_FILES);
    return EXIT_USAGE;
  }
  const valid = await validated(session, files, io);
  if (valid.length !== files.length) return EXIT_USAGE;
  if (args.command !== RUN) {
    io.log(`${valid.length} test file(s) are valid.`);
    return EXIT_OK;
  }
  const tag = args.options["--tag"];
  const existing = await session.testsByName();
  const startedMs = Math.round(io.now() * 1000);
  const outcomes: Outcome[] = [];
  for (const test of valid) {
    if (tag !== undefined && !test.tags.includes(tag)) continue;
    const testId = await session.save(existing.get(test.name), test.source);
    io.log(`Running ${test.name} ...`);
    try {
      const run = driver === null ? await hosted(session, testId, args, io) : await external(session, testId, driver);
      outcomes.push({ name: test.name, path: test.path, run });
    } catch (error) {
      outcomes.push({ name: test.name, path: test.path, problem: problemOf(error) });
    }
  }
  if (outcomes.length === 0) {
    io.log(`No test file has the tag '${tag}'.`);
    return EXIT_USAGE;
  }
  const url = consoleUrl(io.environ(), baseUrl) + QUALITY_PATH.replace("{agent}", agent);
  for (const line of consoleLines(outcomes, url)) io.log(line);
  if (args.options["--junit"]) await io.write(args.options["--junit"], junitXml(outcomes));
  if (args.options["--ctrf"]) {
    await io.write(args.options["--ctrf"], ctrfJson(outcomes, startedMs, Math.round(io.now() * 1000)));
  }
  return outcomes.every(passed) ? EXIT_OK : EXIT_FAILED;
}

/** Run one `hiro test` command line; resolves to the exit code. */
export async function runTestCli(argv: string[], io: TestIo): Promise<number> {
  let args: TestArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    io.log(problemOf(error));
    return EXIT_USAGE;
  }
  const environ = io.environ();
  const agent = args.options["--agent"] ?? (environ[AGENT_ENV] ?? "").trim();
  if (!agent) {
    io.log(MISSING_AGENT);
    return EXIT_USAGE;
  }
  const apiKey = (environ[API_KEY_ENV] ?? "").trim();
  if (!apiKey) {
    io.log(MISSING_KEY);
    return EXIT_USAGE;
  }
  const baseUrl = configuredBaseUrl(environ[API_BASE_ENV]);
  if (baseUrl === undefined) {
    io.log(MISSING_BASE_MESSAGE);
    return EXIT_USAGE;
  }
  const client = createClient({
    apiKey,
    baseUrl,
    product: environ[PRODUCT_ENV] || DEFAULT_PRODUCT,
    ...(io.fetch ? { fetch: io.fetch } : {}),
  });
  try {
    return await runAll(args, io, new Session(client.raw, agent), agent, baseUrl);
  } catch (error) {
    io.log(problemOf(error));
    return error instanceof HiroError ? EXIT_FAILED : EXIT_USAGE;
  }
}
