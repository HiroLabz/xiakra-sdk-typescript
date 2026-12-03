/** `connect()` phase 3: managed tools and the instance report. */

import { jsonSchema, type ToolSet } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetWarnings } from "../observe/log";
import { config, connected, down, holding, json, Server, tempDir, TOOL } from "./support";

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

// --- phase 3: managed tools -------------------------------------------------------------

describe("managed tools", () => {
  it("runs in Xiakra and offers OpenAI, Anthropic and Vercel shapes", async () => {
    const server = new Server(config(), { "/tools/slack_get_message/invoke": { key: "slack_get_message", output: "hello" } });
    const agent = await connected(server, dir.path);

    expect(await agent.tool("slack_get_message").call({ channel: "C1" })).toBe("hello");
    expect(server.bodies("/invoke")).toEqual([{ arguments: { channel: "C1" }, approval_id: null }]);
    expect(agent.tools[0]!.openaiSchema().function.parameters).toEqual(TOOL.input_schema);
    expect(agent.tools[0]!.anthropicSchema().input_schema).toEqual(TOOL.input_schema);
    const tools: ToolSet = { slack_get_message: agent.tools[0]!.asVercelTool(jsonSchema) };
    expect(tools.slack_get_message!.inputSchema).toMatchObject({ jsonSchema: TOOL.input_schema });
    const execute = tools.slack_get_message!.execute!;
    expect(await execute({ channel: "C2" }, { toolCallId: "c", messages: [], context: {} })).toBe("hello");
  });

  it("passes the approval id of a held call", async () => {
    const server = new Server(config({ approval_rules: [{ tool_pattern: "slack_*", outcome: "require_approval" }] }), {
      "/tool-calls/check": { decision: "pending", approval_id: "ap_9" },
      "/approvals/ap_9": { status: "approved" },
      "/invoke": { output: "ok" },
    });
    const agent = await connected(server, dir.path);

    expect(await agent.tool("slack_get_message").call({ channel: "C1" })).toBe("ok");
    expect(server.bodies("/invoke")[0]).toMatchObject({ approval_id: "ap_9" });
  });

  it("does not invoke a held call that is rejected", async () => {
    const server = new Server(config({ approval_rules: [{ tool_pattern: "slack_*", outcome: "require_approval" }] }), {
      "/tool-calls/check": { decision: "deny", reason: "Not today." },
    });
    const output = await (await connected(server, dir.path)).tool("slack_get_message").call({});
    expect(output).toBe("Tool call refused: Not today.");
    expect(server.bodies("/invoke")).toEqual([]);
  });

  it.each([
    [json(409, { error: { code: "integration_not_connected", message: "Slack is not connected." } }), "Tool call failed: Slack is not connected."],
    [json(409, { error: { code: "approval_required", message: "This call needs an approval." } }), "Tool call failed: This call needs an approval."],
    [json(502, {}), "Tool call failed: HTTP 502"],
  ])("turns a failure into a readable string", async (response, expected) => {
    const server = new Server(config(), { "/invoke": response });
    expect(await (await connected(server, dir.path)).tool("slack_get_message").call({ channel: "C1" })).toBe(expected);
  });

  it("turns a network failure into a readable string", async () => {
    const server = new Server(config(), { "/invoke": down });
    expect(await (await connected(server, dir.path)).tool("slack_get_message").call()).toBe("Tool call failed: TypeError");
  });

  it("refuses an unserved tool locally", async () => {
    const server = new Server(config());
    const agent = await connected(server, dir.path);
    const stale = agent.tool("slack_get_message");
    server.config = config({ tools: [] });
    await agent.refresh();

    expect(() => agent.tool("slack_get_message")).toThrow("not served");
    expect(await stale.call({ channel: "C1" })).toBe("Tool call refused: slack_get_message is not served to this environment.");
    expect(server.bodies("/invoke")).toEqual([]);
  });
});

// --- phase 3: instance report -----------------------------------------------------------

describe("instance report", () => {
  it("lists only the gates this process applies", async () => {
    const server = holding({});
    const agent = await connected(server, dir.path);
    await agent.registerTools([lookupOrder]);

    expect(await agent.reportInstance()).toBe(true);
    agent.gate(lookupOrder);
    await agent.checkInput("hi");
    expect(await agent.reportInstance()).toBe(true);

    const [first, second] = server.bodies("/instance") as Array<Record<string, unknown>>;
    expect(first).toEqual({ sdk_language: "typescript", sdk_version: "0.1.0", frameworks: ["typescript"], enforced_gates: [] });
    expect(second!.enforced_gates).toEqual(["approvals", "guardrails"]);
  });

  it("reports at start and again when the gates change, when polling is on", async () => {
    const server = holding({});
    const agent = await connected(server, dir.path, { startPolling: true });
    try {
      await vi.waitFor(() => expect(server.bodies("/instance")).toHaveLength(1));
      await agent.guardToolCall("lookup_order");
      await agent.guardToolCall("lookup_order");
      await vi.waitFor(() => expect(server.bodies("/instance")).toHaveLength(2));
      expect((server.bodies("/instance")[1] as { enforced_gates: string[] }).enforced_gates).toEqual(["approvals"]);
    } finally {
      agent.close();
    }
  });

  it("sends reports one at a time, so the latest state lands last", async () => {
    const server = holding({});
    const landed: string[][] = [];
    const slowStale: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { enforced_gates?: string[] }) : {};
      if (url.endsWith("/instance") && body.enforced_gates?.length === 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const response = await server.fetch(input, init);
      if (url.endsWith("/instance")) landed.push(body.enforced_gates ?? []);
      return response;
    };
    const agent = await connected(server, dir.path, { fetch: slowStale });
    agent.gate(lookupOrder);
    const stale = agent.reportInstance();
    await agent.checkInput("hi");
    await Promise.all([stale, agent.reportInstance()]);

    expect(landed.at(-1)).toEqual(["approvals", "guardrails"]);
  });

  it("resolves false instead of rejecting when Xiakra refuses the report", async () => {
    const server = new Server(config(), { "/instance": json(403, { error: { code: "missing_scope", message: "no" } }) });
    expect(await (await connected(server, dir.path)).reportInstance()).toBe(false);
  });
});
