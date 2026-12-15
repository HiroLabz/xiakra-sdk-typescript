/** `connect()` phases 2-3: code tools, managed tools, guardrails, approvals, instance reports. */

import { jsonSchema, tool } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { resetWarnings } from "../observe/log";
import { globMatch } from "./gates";
import { ToolCallRefusedError } from "./index";
import { describe as describeTool, describeAll } from "./tools";
import { config, connected, down, HELD, holding, json, Server, tempDir } from "./support";

let dir: { path: string; remove: () => Promise<void> };

beforeEach(async () => {
  dir = await tempDir();
  resetWarnings();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await dir.remove();
});

function lookupOrder(args: { orderId: string }): string {
  return args.orderId;
}

const zodLookup = z.object({ orderId: z.string() });

class FakeLangChainTool {
  readonly name = "issue_refund";
  readonly description = "Refund an order.";
  readonly schema = z.object({ amount: z.number() });
  readonly ran: unknown[] = [];

  invoke(input: unknown): Promise<string> {
    this.ran.push(input);
    return Promise.resolve(`refunded ${JSON.stringify(input)}`);
  }
}

// --- phase 2: describing and reporting code tools ---------------------------------------

describe("describing tools", () => {
  it("reads the schema of every supported shape", () => {
    const vercel = describeAll({
      lookup_order: tool({ description: "Find an order.", inputSchema: zodLookup, execute: () => Promise.resolve("x") }),
      raw_schema: tool({ description: "Raw.", inputSchema: jsonSchema({ type: "object" }), execute: () => Promise.resolve("y") }),
    });
    const openai = describeTool({ type: "function", function: { name: "f", parameters: { type: "object" } } });
    const anthropic = describeTool({ name: "a", description: "A.", input_schema: { type: "object" } });
    const langchain = describeTool(new FakeLangChainTool());

    expect(vercel.map((spec) => [spec.name, spec.framework])).toEqual([
      ["lookup_order", "vercel-ai"],
      ["raw_schema", "vercel-ai"],
    ]);
    expect(vercel[0]!.input_schema).toMatchObject({ type: "object", properties: { orderId: { type: "string" } }, required: ["orderId"] });
    expect(vercel[1]!.input_schema).toEqual({ type: "object" });
    expect([openai?.framework, anthropic?.framework, langchain?.framework]).toEqual(["openai", "anthropic", "langchain"]);
    expect(langchain?.input_schema).toMatchObject({ properties: { amount: { type: "number" } } });
    expect(describeTool(lookupOrder)).toEqual({ name: "lookupOrder", description: "", input_schema: {}, framework: "typescript" });
    expect(describeTool(42)).toBeUndefined();
    expect(describeAll([lookupOrder, lookupOrder, 42]).map((spec) => spec.name)).toEqual(["lookupOrder"]);
  });

  it("turns a schema it cannot convert into {}", () => {
    const opaque = { "~standard": { version: 1, vendor: "other", validate: () => ({ value: 1 }) } };
    expect(describeTool({ name: "x", input_schema: opaque })?.input_schema).toEqual({});
  });
});

describe("registerTools", () => {
  it("sends schemas only, never arguments", async () => {
    const server = new Server(config());
    const agent = await connected(server, dir.path);

    expect(await agent.registerTools({ lookup_order: tool({ description: "Find an order.", inputSchema: zodLookup, execute: () => Promise.resolve("x") }) })).toBe(1);

    const [body] = server.bodies("/code-tools") as [{ tools: Array<Record<string, unknown>> }];
    expect(server.requests.find((seen) => seen.path.endsWith("/code-tools"))?.method).toBe("PUT");
    expect(body.tools).toHaveLength(1);
    expect(Object.keys(body.tools[0]!).sort()).toEqual(["description", "framework", "input_schema", "name"]);
    expect(body.tools[0]).toMatchObject({ name: "lookup_order", description: "Find an order.", framework: "vercel-ai" });
  });

  it("never rejects, resolving 0 on an HTTP or network failure", async () => {
    const forbidden = new Server(config(), { "/code-tools": json(403, { error: { code: "missing_scope", message: "no" } }) });
    const unreachable = new Server(config(), { "/code-tools": down });
    expect(await (await connected(forbidden, dir.path)).registerTools([lookupOrder])).toBe(0);
    expect(await (await connected(unreachable, dir.path)).registerTools([lookupOrder])).toBe(0);
  });

  it("drops names the API refuses and cuts long fields", async () => {
    const server = new Server(config());
    const agent = await connected(server, dir.path);
    const long = { name: "n".repeat(200), description: "d".repeat(3000), input_schema: {} };

    expect(await agent.registerTools([{ name: "has space", input_schema: {} }, long])).toBe(1);
    const [body] = server.bodies("/code-tools") as [{ tools: Array<{ name: string; description: string }> }];
    expect([body.tools[0]!.name.length, body.tools[0]!.description.length]).toEqual([128, 2000]);
  });
});

// --- phase 3: guardrails ----------------------------------------------------------------

describe("guardrails", () => {
  it("allows without calling Xiakra when none are configured", async () => {
    const server = new Server(config());
    const verdict = await (await connected(server, dir.path)).checkInput("hello");
    expect([verdict.allowed, verdict.decision]).toEqual([true, "allow"]);
    expect(server.bodies("/guardrails/check")).toEqual([]);
  });

  it("returns the verdict and the redaction", async () => {
    const server = new Server(config({ guardrails: { pii_action: "redact" } }), {
      "/guardrails/check": { decision: "redact", reasons: ["pii"], redacted_text: "[x]" },
    });
    const agent = await connected(server, dir.path, { captureContent: false });

    const verdict = await agent.checkOutput("my card is 4242");

    expect(verdict.allowed).toBe(true);
    expect(verdict.reasons).toEqual(["pii"]);
    expect(verdict.text("my card is 4242")).toBe("[x]");
    expect(server.bodies("/guardrails/check")).toEqual([{ stage: "output", text: "my card is 4242", capture_content: false }]);
  });

  it("sends the tool_result stage and reads a block", async () => {
    const server = new Server(config({ guardrails: {} }), { "/guardrails/check": { decision: "block", reasons: ["secret"] } });
    const verdict = await (await connected(server, dir.path)).checkToolResult("sk_live_1");
    expect([verdict.allowed, verdict.skipped]).toEqual([false, false]);
    expect(server.bodies("/guardrails/check")[0]).toMatchObject({ stage: "tool_result" });
  });

  it.each([
    ["open", "allow"],
    ["closed", "block"],
  ])("follows fail mode %s when Xiakra is unreachable", async (mode, decision) => {
    const server = new Server(config({ guardrails: {}, fail_modes: { guardrails: mode, approvals: "closed" } }), {
      "/guardrails/check": down,
    });
    const verdict = await (await connected(server, dir.path)).checkInput("hi");
    expect([verdict.decision, verdict.skipped]).toEqual([decision, true]);
  });

  it("follows the fail mode on an HTTP error too", async () => {
    const server = new Server(config({ guardrails: {}, fail_modes: { guardrails: "closed", approvals: "closed" } }), {
      "/guardrails/check": json(500, {}),
    });
    expect((await (await connected(server, dir.path)).checkInput("hi")).decision).toBe("block");
  });
});

// --- phase 3: approvals -----------------------------------------------------------------

describe("approvals", () => {
  it("matches patterns like Python's fnmatchcase", () => {
    expect(globMatch("issue_refund", "issue_*")).toBe(true);
    expect(globMatch("issue_refund", "Issue_*")).toBe(false);
    expect(globMatch("a.b", "a?b")).toBe(true);
    expect(globMatch("axb", "a.b")).toBe(false);
    expect(globMatch("tool1", "tool[0-9]")).toBe(true);
    expect(globMatch("tool1", "tool[!0-9]")).toBe(false);
  });

  it("allows a call no rule names without a network call", async () => {
    const server = holding({});
    const decision = await (await connected(server, dir.path)).guardToolCall("lookup_order", { id: 1 });
    expect([decision.allowed, decision.decision]).toEqual([true, "allow"]);
    expect(server.bodies("/tool-calls/check")).toEqual([]);
  });

  it("waits for a pending approval, polling until it is approved", async () => {
    const statuses = ["pending", "pending", "approved"];
    const sleeps: number[] = [];
    const server = holding({
      "/tool-calls/check": { decision: "pending", approval_id: "ap_1" },
      "/approvals/ap_1": () => ({ status: statuses.shift() }),
    });
    const agent = await connected(server, dir.path, {
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });

    const decision = await agent.guardToolCall("issue_refund", { amount: 5 });

    expect([decision.allowed, decision.decision, decision.approvalId]).toEqual([true, "approved", "ap_1"]);
    expect(server.bodies("/tool-calls/check")).toEqual([{ tool_name: "issue_refund", arguments: { amount: 5 }, capture_content: true }]);
    expect(server.bodies("/approvals/ap_1")).toHaveLength(3);
    expect(sleeps).toEqual([2000, 2000]);
  });

  it.each([
    ["denied", "rejected"],
    ["expired", "expired"],
  ])("refuses an approval that was %s", async (status, decision) => {
    const server = holding({ "/tool-calls/check": { decision: "pending", approval_id: "ap_1" }, "/approvals/ap_1": { status } });
    const result = await (await connected(server, dir.path)).guardToolCall("issue_refund");
    expect([result.allowed, result.decision]).toEqual([false, decision]);
  });

  it("times out an unanswered approval and refuses", async () => {
    const server = holding({ "/tool-calls/check": { decision: "pending", approval_id: "ap_1" }, "/approvals/ap_1": { status: "pending" } });
    const result = await (await connected(server, dir.path)).guardToolCall("issue_refund", {}, { timeoutSeconds: 0 });
    expect([result.allowed, result.decision]).toEqual([false, "timeout"]);
  });

  it("waits up to Studio's approval timeout by default", async () => {
    const server = holding(
      { "/tool-calls/check": { decision: "pending", approval_id: "ap_1" }, "/approvals/ap_1": { status: "pending" } },
      { approval_timeout_seconds: 4 }
    );
    const agent = await connected(server, dir.path);
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const slept: number[] = [];
    const waiting = await connected(server, dir.path, {
      sleep: (ms) => {
        slept.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    });

    const result = await waiting.guardToolCall("issue_refund");

    expect(agent.approvalRules).toEqual(HELD);
    expect(result.decision).toBe("timeout");
    expect(slept).toEqual([2000, 2000]);
  });

  it.each([
    ["closed", false, "deny"],
    ["open", true, "skipped"],
  ])("follows fail mode %s when Xiakra is unreachable", async (mode, allowed, decision) => {
    const server = holding({ "/tool-calls/check": down }, { fail_modes: { guardrails: "open", approvals: mode } });
    const result = await (await connected(server, dir.path)).guardToolCall("issue_refund");
    expect([result.allowed, result.decision]).toEqual([allowed, decision]);
  });

  it("carries the rule's reason on a deny", async () => {
    const server = holding({ "/tool-calls/check": { decision: "deny", reason: "Refunds are off." } });
    const result = await (await connected(server, dir.path)).guardToolCall("issue_refund");
    expect([result.allowed, result.reason, result.refusal]).toEqual([false, "Refunds are off.", "Tool call refused: Refunds are off."]);
  });
});

// --- phase 3: gated tools ---------------------------------------------------------------

async function denying(): Promise<{ agent: Awaited<ReturnType<typeof connected>>; server: Server }> {
  const server = holding({ "/tool-calls/check": { decision: "deny", reason: "No." } });
  return { agent: await connected(server, dir.path), server };
}

describe("gate", () => {
  it("does not run a refused function, and checks its arguments", async () => {
    const { agent, server } = await denying();
    const ran: number[] = [];
    const issue_refund = (args: { amount: number }): string => {
      ran.push(args.amount);
      return "done";
    };

    expect(await agent.gate(issue_refund)({ amount: 5 })).toBe("Tool call refused: No.");
    expect(ran).toEqual([]);
    expect(server.bodies("/tool-calls/check")[0]).toMatchObject({ tool_name: "issue_refund", arguments: { amount: 5 } });
  });

  it("can throw instead", async () => {
    const { agent } = await denying();
    const issue_refund = (): string => "done";
    await expect(agent.gate(issue_refund, { onRefuse: "throw" })()).rejects.toBeInstanceOf(ToolCallRefusedError);
  });

  it("runs an allowed async function, and needs a name for an anonymous one", async () => {
    const agent = await connected(holding({}), dir.path);
    const lookup = async (orderId: string): Promise<string> => Promise.resolve(`order ${orderId}`);
    expect(await agent.gate(lookup)("7")).toBe("order 7");
    expect(() => agent.gate((() => (x: number) => x)())).toThrow(TypeError);
  });

  it("wraps a Vercel AI SDK tool's execute, alone or in a record", async () => {
    const { agent, server } = await denying();
    const ran: unknown[] = [];
    const refund = tool({
      description: "Refund.",
      inputSchema: z.object({ amount: z.number() }),
      execute: async (input) => {
        ran.push(input);
        return Promise.resolve("ran");
      },
    });

    const one = agent.gate(refund, { name: "issue_refund" });
    const record = agent.gate({ issue_refund: refund });
    const options = { toolCallId: "c1", messages: [], context: {} };

    expect(await one.execute({ amount: 5 }, options)).toBe("Tool call refused: No.");
    expect(await record.issue_refund.execute({ amount: 6 }, options)).toBe("Tool call refused: No.");
    expect(ran).toEqual([]);
    expect(one.description).toBe("Refund.");
    expect(server.bodies("/tool-calls/check")).toMatchObject([{ arguments: { amount: 5 } }, { arguments: { amount: 6 } }]);
    expect(() => agent.gate(refund)).toThrow(/pass \{ name \}/);
  });

  it("wraps a LangChain tool's invoke, reading a tool call's args", async () => {
    const { agent, server } = await denying();
    const original = new FakeLangChainTool();
    const gated = agent.gate(original);

    expect(await gated.invoke({ type: "tool_call", id: "1", name: "issue_refund", args: { amount: 5 } })).toBe("Tool call refused: No.");
    expect(original.ran).toEqual([]);
    expect(gated).toBeInstanceOf(FakeLangChainTool);
    expect([gated.name, gated.description]).toEqual(["issue_refund", "Refund an order."]);
    expect(server.bodies("/tool-calls/check")[0]).toMatchObject({ arguments: { amount: 5 } });
  });

  it("runs an allowed LangChain tool", async () => {
    const agent = await connected(holding({ "/tool-calls/check": { decision: "allow" } }), dir.path);
    const original = new FakeLangChainTool();
    expect(await agent.gate(original).invoke({ amount: 1 })).toBe('refunded {"amount":1}');
  });

  it("refuses to gate a shape it does not know", async () => {
    const agent = await connected(new Server(config()), dir.path);
    expect(() => agent.gate({})).toThrow(TypeError);
  });
});
