/** `connect()`: served instructions, ETag polling, disk cache and code fallback. */

import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { resetWarnings } from "../observe/log";
import { HiroSpanProcessor } from "../observe/processor";
import { runtime } from "../observe/state";
import { cachePath, readCache } from "./cache";
import { CONFIG_VERSION_ATTR, connect } from "./index";
import { AGENT, BASE, config, connected, down, json, Server, tempDir, TOOL, type Seen } from "./support";

const ETAG_1 = 'W/"cfg:1"';
const ETAG_2 = 'W/"cfg:2"';

function served(version: number, text: string, etag: string): Response {
  return json(200, { agent_id: AGENT, version, instructions: text, variables: { tone: "warm" }, gateway: { enabled: false } }, { ETag: etag });
}

function sequence(...responses: Array<Response | (() => never)>): (seen: Seen) => Response {
  let index = 0;
  return () => {
    const next = responses[Math.min(index, responses.length - 1)]!;
    index += 1;
    return next instanceof Response ? next.clone() : next();
  };
}

let dir: { path: string; remove: () => Promise<void> };
let warnings: string[];

beforeEach(async () => {
  dir = await tempDir();
  resetWarnings();
  warnings = [];
  vi.spyOn(console, "warn").mockImplementation((message: string) => void warnings.push(message));
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  runtime.configVersion = undefined;
  await dir.remove();
});

describe("served instructions", () => {
  it("fetches live instructions and version with the key in the header", async () => {
    const server = new Server(sequence(served(1, "Be kind.", ETAG_1)));
    const agent = await connected(server, dir.path);

    expect([agent.instructions, agent.version, agent.source]).toEqual(["Be kind.", 1, "live"]);
    expect(agent.variables).toEqual({ tone: "warm" });
    expect(server.requests[0]!.path).toBe(`/v1/connected/${AGENT}/config`);
    expect(server.requests[0]!.headers.get("authorization")).toBe("Bearer sk_test");
  });

  it("keeps the current version on a 304 and sends the ETag", async () => {
    const server = new Server(sequence(served(1, "Be kind.", ETAG_1), new Response(null, { status: 304 })));
    const agent = await connected(server, dir.path);

    expect(await agent.refresh()).toBe(false);
    expect(server.requests.map((seen) => seen.headers.get("if-none-match"))).toEqual([null, ETAG_1]);
    expect([agent.instructions, agent.version]).toEqual(["Be kind.", 1]);
  });

  it("picks a new version up on refresh", async () => {
    const server = new Server(sequence(served(1, "v1", ETAG_1), served(2, "v2", ETAG_2)));
    const agent = await connected(server, dir.path);

    expect(await agent.refresh()).toBe(true);
    expect([agent.instructions, agent.version]).toEqual(["v2", 2]);
  });

  it("takes the latest body when only the ETag changed (approval rules, same version)", async () => {
    const rules = [{ tool_pattern: "refund_*", outcome: "require_approval" }];
    const server = new Server(
      sequence(json(200, config(), { ETag: ETAG_1 }), json(200, config({ approval_rules: rules }), { ETag: ETAG_2 }))
    );
    const agent = await connected(server, dir.path);

    expect(await agent.refresh()).toBe(false);
    expect(agent.approvalRules).toEqual(rules);
  });

  it("uses the cache when Xiakra is unreachable at start", async () => {
    (await connected(new Server(sequence(served(3, "Cached text.", ETAG_1))), dir.path)).close();
    const agent = await connected(new Server(down), dir.path);

    expect([agent.instructions, agent.version, agent.source]).toEqual(["Cached text.", 3, "cache"]);
  });

  it("uses the fallback on no_published_config and says so once", async () => {
    const server = new Server(() => json(404, { error: { code: "no_published_config", message: "x" } }));
    const agent = await connected(server, dir.path);
    await agent.refresh();

    expect([agent.instructions, agent.version, agent.source]).toEqual(["From code.", null, "fallback"]);
    expect(warnings.filter((message) => message.includes("fallback"))).toHaveLength(1);
  });

  it("never rejects at start on a 403 missing_scope, and warns with the API's message", async () => {
    const server = new Server(() => json(403, { error: { code: "missing_scope", message: "Needs connected:config." } }));
    const agent = await connected(server, dir.path);

    expect(agent.source).toBe("fallback");
    expect(warnings.some((message) => message.includes("Needs connected:config."))).toBe(true);
    await expect(agent.refresh()).rejects.toThrow("Needs connected:config.");
  });

  it("ignores a corrupt cache", async () => {
    await writeFile(cachePath(dir.path, AGENT), "{not json", "utf-8");
    const agent = await connected(new Server(down), dir.path);

    expect([agent.instructions, agent.source]).toEqual(["From code.", "fallback"]);
  });

  it("ignores a cache that belongs to another agent", async () => {
    const other = { agent_id: "someone_else", version: 9, etag: "x", instructions: "Not mine.", variables: {}, fetched_at: "" };
    await writeFile(cachePath(dir.path, AGENT), JSON.stringify(other), "utf-8");
    const agent = await connected(new Server(down), dir.path);

    expect(agent.instructions).toBe("From code.");
  });

  it("writes the cache atomically, with the Python SDK's field names and no leftovers", async () => {
    await connected(new Server(config()), dir.path);

    const written = JSON.parse(await readFile(cachePath(dir.path, AGENT), "utf-8")) as Record<string, unknown>;
    expect(Object.keys(written).sort()).toEqual(
      [
        "agent_id", "approval_rules", "approval_timeout_seconds", "etag", "fail_modes", "fetched_at",
        "guardrails", "instructions", "tools", "variables", "version",
      ].sort()
    );
    expect([written.agent_id, written.version, written.etag]).toEqual([AGENT, 3, 'W/"c:3"']);
    expect(await readdir(dir.path)).toEqual([`${AGENT}.json`]);
  });
});

describe("tools, rules and gates in the config", () => {
  it("serves and caches the tools, rules and guardrail config", async () => {
    const rules = [{ tool_pattern: "refund_*", outcome: "require_approval" }];
    const agent = await connected(new Server(config({ approval_rules: rules, guardrails: { blocked_patterns: ["x"] } })), dir.path);

    expect(agent.tools.map((tool) => tool.key)).toEqual(["slack_get_message"]);
    expect(agent.approvalRules).toEqual(rules);
    expect(agent.guardrailsConfigured).toBe(true);
    const cached = await readCache(cachePath(dir.path, AGENT), AGENT);
    expect(cached?.approval_rules).toEqual(rules);
    expect(cached?.tools).toEqual([TOOL]);
  });

  it("still reads a phase-one cache without the tool and gate fields", async () => {
    const path = cachePath(dir.path, AGENT);
    await writeFile(path, JSON.stringify({ agent_id: AGENT, version: 1, etag: "e", instructions: "Old.", variables: {}, fetched_at: "" }));

    const cached = await readCache(path, AGENT);
    expect([cached?.tools, cached?.approval_rules, cached?.guardrails]).toEqual([[], [], null]);
    expect(cached?.fail_modes).toEqual({ guardrails: "open", approvals: "closed" });
    expect(cached?.approval_timeout_seconds).toBe(600);
  });
});

describe("background polling", () => {
  it("never rejects, backs off on failure, and recovers with the ETag", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const server = new Server(sequence(served(1, "v1", ETAG_1), down, down, served(2, "v2", ETAG_2)));
    const agent = await connected(server, dir.path, { startPolling: true, pollSeconds: 30 });
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(server.bodies("/config")).toHaveLength(2);
      expect([agent.instructions, agent.version]).toEqual(["v1", 1]);
      await vi.advanceTimersByTimeAsync(72_000); // the first backoff is 48 to 72 seconds
      expect(server.bodies("/config")).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(180_000); // the second is at most 172.8 seconds
      expect(server.bodies("/config")).toHaveLength(4);
      expect([agent.instructions, agent.version]).toEqual(["v2", 2]);
      const configCalls = server.requests.filter((seen) => seen.path.endsWith("/config"));
      expect(configCalls[1]!.headers.get("if-none-match")).toBe(ETAG_1);
    } finally {
      agent.close();
    }
    await vi.advanceTimersByTimeAsync(600_000);
    expect(server.bodies("/config")).toHaveLength(4);
    vi.useRealTimers();
    await vi.waitFor(async () => {
      const written = JSON.parse(await readFile(cachePath(dir.path, AGENT), "utf-8")) as { version: number };
      expect(written.version).toBe(2);
    });
  });
});

describe("connect()", () => {
  const saved = { ...process.env };
  let cwd: string;

  beforeEach(() => {
    cwd = process.cwd();
    process.chdir(dir.path);
  });

  afterEach(() => {
    process.chdir(cwd);
    process.env = { ...saved };
  });

  it("reads the key, agent and host from the environment", async () => {
    process.env.HIRO_OBSERVE_KEY = "sk_env";
    process.env.HIRO_AGENT_ID = AGENT;
    process.env.HIRO_API_BASE = BASE;
    const server = new Server(config());

    const agent = await connect({ cacheDir: dir.path, fetch: server.fetch, startPolling: false });

    expect(agent.instructions).toBe("Be kind.");
    expect(server.requests[0]!.headers.get("authorization")).toBe("Bearer sk_env");
  });

  it("says what to set when the key or the agent is missing", async () => {
    delete process.env.HIRO_OBSERVE_KEY;
    process.env.HIRO_AGENT_ID = AGENT;
    await expect(connect()).rejects.toThrow("Pass apiKey or set HIRO_OBSERVE_KEY.");

    process.env.HIRO_OBSERVE_KEY = "sk_env";
    delete process.env.HIRO_AGENT_ID;
    await expect(connect()).rejects.toThrow("Pass agentId or set HIRO_AGENT_ID.");
  });

  it("reads the key from a .env file in the working directory", async () => {
    delete process.env.HIRO_OBSERVE_KEY;
    await writeFile(join(dir.path, ".env"), "HIRO_OBSERVE_KEY=sk_file\n");
    const server = new Server(config());

    await connect({ agentId: AGENT, baseUrl: BASE, cacheDir: dir.path, fetch: server.fetch, startPolling: false });

    expect(server.requests[0]!.headers.get("authorization")).toBe("Bearer sk_file");
  });
});

describe("observe", () => {
  it("stamps new spans with the config version, and stops when the agent closes", async () => {
    const memory = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new HiroSpanProcessor(new SimpleSpanProcessor(memory), { captureContent: true })],
    });
    const agent = await connected(new Server(config({ version: 4 })), dir.path);
    const tracer = provider.getTracer("t");

    tracer.startSpan("llm", { attributes: { "gen_ai.system": "openai" } }).end();
    agent.close();
    tracer.startSpan("llm-after", { attributes: { "gen_ai.system": "openai" } }).end();

    const [first, second] = memory.getFinishedSpans();
    expect(first!.attributes[CONFIG_VERSION_ATTR]).toBe(4);
    expect(second!.attributes[CONFIG_VERSION_ATTR]).toBeUndefined();
  });

  it("follows observe's captureContent unless connect() sets it", async () => {
    const agent = await connected(new Server(config()), dir.path);
    const explicit = await connected(new Server(config()), dir.path, { captureContent: true });
    const before = runtime.settings;
    runtime.settings = { captureContent: false } as typeof runtime.settings;
    try {
      expect(agent.captureContent).toBe(false);
      expect(explicit.captureContent).toBe(true);
    } finally {
      runtime.settings = before;
    }
    expect(agent.captureContent).toBe(true);
  });
});
