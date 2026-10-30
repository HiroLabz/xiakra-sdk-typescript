import { describe, expect, it } from "vitest";
import { parseArgs } from "./args";
import { buildDriver, splitCommand, type NextTurn } from "./drivers";
import type { CommandResult, HttpReply, TestIo } from "./protocol";
import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, runTestCli } from "./run";

const API = "https://api.test";
const AGENT = "11111111-0000-4000-8000-000000000001";
const BASE = `/v1/agents/${AGENT}`;
const TEST_ID = "22222222-0000-4000-8000-000000000002";
const RUN_ID = "33333333-0000-4000-8000-000000000003";
const SOURCE = "test: Greets\ntags: [smoke]\nsteps:\n  - say: hi\n";
const AGENT_URL = "http://agent.test/v1";
const UNSEEN = "This agent doesn't report which tools it used, so this wasn't checked.";

type Reply = { status: number; body: unknown };
type Handler = Reply | Reply[] | ((body: unknown) => Reply);

class FakeIo implements TestIo {
  files: Map<string, string>;
  env: Record<string, string | undefined>;
  lines: string[] = [];
  posts: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  replies: HttpReply[] = [];
  commands: { argv: string[]; stdin: string; env: Record<string, string> }[] = [];
  commandResults: CommandResult[] = [];
  slept: number[] = [];
  clock = 1000;
  api = new Map<string, Handler>();
  calls: { key: string; body: unknown }[] = [];

  constructor(files: Record<string, string> = {}, env?: Record<string, string>) {
    this.files = new Map(Object.entries(files));
    this.env = env ?? { HIRO_API_KEY: "hiro_sk_test", HIRO_API_BASE: API, HIRO_CONSOLE_URL: "http://console.test" };
  }

  environ = () => ({ ...this.env });
  log = (message: string) => {
    this.lines.push(message);
  };
  read = (path: string) => {
    const found = this.files.get(path);
    return found === undefined ? Promise.reject(new Error(`no file ${path}`)) : Promise.resolve(found);
  };
  write = (path: string, source: string) => {
    this.files.set(path, source);
    return Promise.resolve();
  };
  isDir = (path: string) =>
    Promise.resolve([...this.files.keys()].some((key) => key.startsWith(`${path.replace(/\/+$/, "")}/`)));
  listFiles = (root: string) => {
    const prefix = `${root.replace(/\/+$/, "")}/`;
    return Promise.resolve([...this.files.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)));
  };
  postJson = (url: string, headers: Record<string, string>, body: unknown) => {
    this.posts.push({ url, headers, body });
    const reply = this.replies.shift();
    return reply ? Promise.resolve(reply) : Promise.reject(new Error("no canned agent reply"));
  };
  runCommand = (argv: string[], stdin: string, env: Record<string, string>) => {
    this.commands.push({ argv, stdin, env });
    const result = this.commandResults.shift();
    return result ? Promise.resolve(result) : Promise.reject(new Error("no canned command result"));
  };
  sleep = (seconds: number) => {
    this.slept.push(seconds);
    this.clock += seconds;
    return Promise.resolve();
  };
  now = () => this.clock;

  fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    this.calls.push({ key, body });
    const handler = this.api.get(key);
    if (handler === undefined) throw new Error(`unexpected API call ${key}`);
    const reply = typeof handler === "function" ? handler(body) : Array.isArray(handler) ? handler.shift() : handler;
    if (!reply) throw new Error(`no more replies for ${key}`);
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } })
    );
  }) as typeof fetch;

  get output(): string {
    return this.lines.join("\n");
  }

  sent(key: string): unknown[] {
    return this.calls.filter((call) => call.key === key).map((call) => call.body);
  }
}

function turn(trial = 1, index = 0, message = "hi"): NextTurn {
  return {
    trial,
    attempt: 0,
    chat: 0,
    turn: index,
    message,
    messages: [{ role: "user", content: message }],
    conversation_id: `${RUN_ID}:${trial}:0:0`,
  };
}

function run(status = "running", extra: Record<string, unknown> = {}) {
  return { id: RUN_ID, status, total: 1, passed: 0, ...extra };
}

function detail(status: string, trials: unknown[] = []) {
  return { ...run(status, { passed: ["pass", "flaky"].includes(status) ? 1 : 0, duration_ms: 1500 }), trials };
}

function mockSync(io: FakeIo, existing: { id: string; name: string }[] = []) {
  io.api.set(`POST ${BASE}/agent-tests:validate`, {
    status: 200,
    body: { valid: true, errors: [], spec: { test: "Greets", tags: ["smoke"] } },
  });
  io.api.set(`GET ${BASE}/agent-tests`, { status: 200, body: existing });
  io.api.set(`POST ${BASE}/agent-tests`, { status: 201, body: { id: TEST_ID } });
  io.api.set(`PUT ${BASE}/agent-tests/${TEST_ID}`, { status: 200, body: { id: TEST_ID } });
}

function openai(content: string, message: Record<string, unknown> = {}): HttpReply {
  return { status: 200, body: { choices: [{ message: { role: "assistant", content, ...message } }], usage: { total_tokens: 7 } } };
}

describe("hiro test command lines", () => {
  it.each([
    [["test"]],
    [["test", "explode", "a.agenttest.yaml"]],
    [["test", "run"]],
    [["test", "run", "a.agenttest.yaml", "--driver", "grpc"]],
    [["test", "run", "a.agenttest.yaml", "--driver", "openai"]],
    [["test", "run", "a.agenttest.yaml", "--driver", "command"]],
    [["test", "run", "a.agenttest.yaml", "--header", "no-colon"]],
    [["test", "run", "a.agenttest.yaml", "--timeout", "soon"]],
    [["test", "validate", "a.agenttest.yaml", "--driver", "openai"]],
  ])("prints the usage for %j", async (argv) => {
    const io = new FakeIo();
    expect(await runTestCli([...argv, "--agent", AGENT], io)).toBe(EXIT_USAGE);
    expect(io.output).toContain("hiro test");
  });

  it("asks for the agent and the key", async () => {
    let io = new FakeIo();
    expect(await runTestCli(["test", "run", "a.agenttest.yaml"], io)).toBe(EXIT_USAGE);
    expect(io.output).toContain("--agent");
    io = new FakeIo({}, {});
    expect(await runTestCli(["test", "run", "a.agenttest.yaml", "--agent", AGENT], io)).toBe(EXIT_USAGE);
    expect(io.output).toContain("HIRO_API_KEY");
  });

  it("refuses a key without a host and sends nothing", async () => {
    const io = new FakeIo({}, { HIRO_API_KEY: "hiro_sk_secret" });
    expect(await runTestCli(["test", "run", "a.agenttest.yaml", "--agent", AGENT], io)).toBe(EXIT_USAGE);
    expect(io.output).toContain("HIRO_API_BASE");
    expect(io.output).not.toContain("hiro_sk_secret");
    expect(io.calls).toEqual([]);
  });
});

describe("hiro test validate", () => {
  it("lists every problem with its line, and only reads test files from a folder", async () => {
    const io = new FakeIo({ "tests/a.agenttest.yaml": "test: x\n", "tests/notes.md": "no" });
    io.api.set(`POST ${BASE}/agent-tests:validate`, {
      status: 200,
      body: { valid: false, errors: [{ path: "steps", message: "Add at least one step.", line: 2 }], spec: null },
    });
    expect(await runTestCli(["test", "validate", "tests", "--agent", AGENT], io)).toBe(EXIT_USAGE);
    expect(io.lines).toEqual(["tests/a.agenttest.yaml is not a valid test:", "  steps (line 2): Add at least one step."]);
  });
});

describe("hiro test run", () => {
  it("drives an outside agent turn by turn while Hiro judges it", async () => {
    const io = new FakeIo({ "a.agenttest.yaml": SOURCE });
    io.env.AGENT_KEY = "sk-agent";
    mockSync(io);
    io.api.set(`POST ${BASE}/agent-tests/${TEST_ID}/runs:external`, { status: 201, body: { run: run(), next: turn() } });
    io.api.set(`POST ${BASE}/agent-test-runs/${RUN_ID}/turns`, { status: 200, body: { run: run("pass"), next: null } });
    io.api.set(`GET ${BASE}/agent-test-runs/${RUN_ID}`, { status: 200, body: detail("pass", [{ n: 1, status: "pass" }]) });
    io.replies = [openai("Hello!", { tool_calls: [{ function: { name: "lookup", arguments: '{"id": "A1"}' } }] })];
    const argv = ["test", "run", "a.agenttest.yaml", "--agent", AGENT, "--driver", "openai", "--url", AGENT_URL];
    argv.push("--model", "m1", "--api-key-env", "AGENT_KEY", "--header", "X-Env: test");
    argv.push("--junit", "out/junit.xml", "--ctrf", "out/ctrf.json");

    expect(await runTestCli(argv, io)).toBe(EXIT_OK);

    expect(io.sent(`POST ${BASE}/agent-tests`)).toEqual([{ source: SOURCE }]);
    const [agentCall] = io.posts;
    expect(agentCall?.url).toBe(`${AGENT_URL}/chat/completions`);
    expect(agentCall?.body).toEqual({ messages: [{ role: "user", content: "hi" }], model: "m1" });
    expect(agentCall?.headers.Authorization).toBe("Bearer sk-agent");
    expect(agentCall?.headers["X-Env"]).toBe("test");
    expect(agentCall?.headers["OATP-Test-Run"]).toBe(RUN_ID);
    expect(agentCall?.headers.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(io.sent(`POST ${BASE}/agent-test-runs/${RUN_ID}/turns`)).toEqual([
      { trial: 1, attempt: 0, turn: 0, reply: "Hello!", tool_calls: [{ name: "lookup", arguments: { id: "A1" } }], tokens: 7 },
    ]);
    expect(io.lines).toContain("PASS  Greets  1/1 runs passed");
    expect(io.lines).toContain("1 of 1 tests passed.");
    expect(io.lines).toContain(`See every run in the console: http://console.test/console/agents/${AGENT}?tab=quality&check=tests`);
    expect(io.files.get("out/junit.xml")).toContain('tests="1" failures="0" errors="0"');
    const ctrf = JSON.parse(io.files.get("out/ctrf.json") ?? "{}") as {
      results: { summary: { passed: number }; tests: { status: string }[] };
    };
    expect(ctrf.results.summary.passed).toBe(1);
    expect(ctrf.results.tests[0]?.status).toBe("passed");
  });

  it("exits 1 on a failed test, names the failing and the skipped checks, and updates by name", async () => {
    const io = new FakeIo({ "a.agenttest.yaml": SOURCE });
    mockSync(io, [{ id: TEST_ID, name: "Greets" }]);
    io.api.set(`POST ${BASE}/agent-tests/${TEST_ID}/runs:external`, { status: 201, body: { run: run(), next: turn() } });
    io.api.set(`POST ${BASE}/agent-test-runs/${RUN_ID}/turns`, { status: 200, body: { run: run("fail"), next: null } });
    const failed = {
      n: 1,
      status: "fail",
      checks: [
        { kind: "mentions", status: "fail", reason: "Did not mention order & <price>." },
        { kind: "used", status: "skip", reason: UNSEEN },
      ],
    };
    io.api.set(`GET ${BASE}/agent-test-runs/${RUN_ID}`, { status: 200, body: detail("fail", [failed]) });
    io.commandResults = [{ code: 0, stdout: "Plain text answer\n", stderr: "" }];
    const argv = ["test", "run", "a.agenttest.yaml", "--agent", AGENT, "--driver", "command"];
    argv.push("--command", "python agent.py --name 'my agent'", "--junit", "j.xml");

    expect(await runTestCli(argv, io)).toBe(EXIT_FAILED);

    expect(io.sent(`PUT ${BASE}/agent-tests/${TEST_ID}`)).toEqual([{ source: SOURCE }]);
    expect(io.sent(`POST ${BASE}/agent-tests`)).toEqual([]);
    const [command] = io.commands;
    expect(command?.argv).toEqual(["python", "agent.py", "--name", "my agent"]);
    expect((JSON.parse(command?.stdin ?? "{}") as { conversation_id: string }).conversation_id).toBe(`${RUN_ID}:1:0:0`);
    expect(command?.env).toEqual({ HIRO_TEST_RUN: RUN_ID, HIRO_TEST_CONVERSATION: `${RUN_ID}:1:0:0` });
    expect(io.sent(`POST ${BASE}/agent-test-runs/${RUN_ID}/turns`)).toEqual([
      { trial: 1, attempt: 0, turn: 0, reply: "Plain text answer", tool_calls: null, tokens: 0 },
    ]);
    expect(io.lines).toContain("      x mentions: Did not mention order & <price>.");
    expect(io.lines).toContain(`    - used not checked: ${UNSEEN}`);
    expect(io.files.get("j.xml")).toContain('failures="1"');
    expect(io.files.get("j.xml")).toContain("order &amp; &lt;price&gt;");
  });

  it("waits for a hosted run on Hiro", async () => {
    const io = new FakeIo({ "a.agenttest.yaml": SOURCE });
    mockSync(io);
    io.api.set(`POST ${BASE}/agent-tests/${TEST_ID}/runs`, { status: 202, body: run("queued") });
    io.api.set(`GET ${BASE}/agent-test-runs/${RUN_ID}`, [
      { status: 200, body: detail("queued") },
      { status: 200, body: detail("running") },
      { status: 200, body: detail("flaky") },
    ]);

    expect(await runTestCli(["test", "run", "a.agenttest.yaml", "--agent", AGENT], io)).toBe(EXIT_OK);
    expect(io.slept).toEqual([2, 2]);
    expect(io.lines[1]).toMatch(/^FLAKY Greets/);
  });

  it("reports a run that could not start, and picks tests by tag", async () => {
    const argv = ["test", "run", "a.agenttest.yaml", "--agent", AGENT];
    let io = new FakeIo({ "a.agenttest.yaml": SOURCE });
    mockSync(io);
    io.api.set(`POST ${BASE}/agent-tests/${TEST_ID}/runs`, {
      status: 422,
      body: { error: { code: "agent_test_needs_cli", message: "Run it from the CLI." } },
    });
    expect(await runTestCli([...argv, "--tag", "smoke"], io)).toBe(EXIT_FAILED);
    expect(io.lines).toContain("    Run it from the CLI.");

    io = new FakeIo({ "a.agenttest.yaml": SOURCE });
    mockSync(io);
    expect(await runTestCli([...argv, "--tag", "nightly"], io)).toBe(EXIT_USAGE);
    expect(io.lines.at(-1)).toBe("No test file has the tag 'nightly'.");
  });

  it("explains a missing agent key variable", async () => {
    const io = new FakeIo({ "a.agenttest.yaml": SOURCE });
    const argv = ["test", "run", "a.agenttest.yaml", "--agent", AGENT, "--driver", "openai", "--url", AGENT_URL, "--api-key-env", "NOPE"];
    expect(await runTestCli(argv, io)).toBe(EXIT_USAGE);
    expect(io.lines).toEqual(["NOPE is not set; it should hold the agent's API key."]);
  });
});

describe("drivers", () => {
  it("the http driver reads the reply and the calls where it is told", async () => {
    const io = new FakeIo();
    const args = parseArgs(["test", "run", "x", "--driver", "http", "--url", "http://a.test/chat", "--reply-field", "data.answer", "--tool-calls-field", "data.calls"]);
    io.replies = [
      { status: 200, body: { data: { answer: "ok", calls: [{ name: "t", arguments: {} }] } } },
      { status: 503, body: "busy" },
      { status: 200, body: { data: {} } },
    ];
    const driver = buildDriver(args, io);

    expect(await driver.answer(turn(), RUN_ID)).toEqual({ reply: "ok", tool_calls: [{ name: "t", arguments: {} }], tokens: 0 });
    expect(io.posts[0]?.body).toMatchObject({ message: "hi", test_run: RUN_ID });
    expect(await driver.answer(turn(), RUN_ID)).toEqual({ error: "The agent answered HTTP 503: busy" });
    const missing = await driver.answer(turn(), RUN_ID);
    expect("error" in missing ? missing.error : "").toContain("no text at 'data.answer'");
  });

  it("reports an unseen tool list as unseen, not empty", async () => {
    const io = new FakeIo();
    io.replies = [openai("hi")];
    const driver = buildDriver(parseArgs(["test", "run", "x", "--driver", "openai", "--url", AGENT_URL]), io);
    expect(await driver.answer(turn(), RUN_ID)).toMatchObject({ tool_calls: null });
  });

  it("splits a command line like a shell", () => {
    expect(splitCommand(`node "my agent.js" --flag 'a b' c\\ d`)).toEqual(["node", "my agent.js", "--flag", "a b", "c d"]);
    expect(() => splitCommand("node 'open")).toThrow("unclosed");
  });
});
