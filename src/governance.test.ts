/** Receipts, incidents, policy, the approvals inbox and bulk agents, over a recording fetch. */

import { describe, expect, it, vi } from "vitest";
import { createClient } from "./client";

const AGENT = "00000000-0000-4000-8000-000000000001";
const TEAM = "00000000-0000-4000-8000-000000000002";
const BASE = "https://api.test";

function setup(body = "{}") {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const fetchMock = vi.fn((url: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(url).replace(BASE, ""),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  });
  const client = createClient({
    apiKey: "hiro_sk_test",
    baseUrl: BASE,
    fetch: fetchMock as unknown as typeof globalThis.fetch,
  });
  return { client, calls };
}

describe("governance methods", () => {
  it("lists receipts, per-run receipts, and returns the CSV export as text", async () => {
    const { client, calls } = setup("id,tool\n1,send\n");
    await client.receipts.list({ limit: 5, agentId: AGENT, since: "2026-01-01" });
    await client.agent(AGENT).runs.receipts("r1");
    const csv = await client.receipts.export({ outcome: "denied", until: "2026-02-01" });

    expect(csv).toBe("id,tool\n1,send\n");
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", `/v1/receipts?limit=5&agent_id=${AGENT}&from=2026-01-01`],
      ["GET", `/v1/agents/${AGENT}/runs/r1/receipts`],
      ["GET", "/v1/receipts/export?outcome=denied&to=2026-02-01"],
    ]);
  });

  it("bulk acts on ids or a team", async () => {
    const { client, calls } = setup();
    await client.agents.bulk("pause", { agentIds: [AGENT] });
    await client.agents.bulk("archive", { teamId: TEAM });
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "/v1/agents/bulk", { action: "pause", agent_ids: [AGENT] }],
      ["POST", "/v1/agents/bulk", { action: "archive", team_id: TEAM }],
    ]);
  });

  it("lists the approvals inbox and decides by id, leaving token routes alone", async () => {
    const { client, calls } = setup();
    await client.approvals.list({ status: "pending", olderThanMinutes: 30 });
    await client.approvals.decide("a1", "edit", { editedAction: { name: "send", args: {} }, note: "ok" });
    await client.approvals.decide("a2", "deny");
    await client.approvals.get("tok");
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["GET", "/v1/approvals?status=pending&older_than_minutes=30", undefined],
      [
        "POST",
        "/v1/approvals/a1/decide",
        { decision: "edit", edited_action: { name: "send", args: {} }, note: "ok" },
      ],
      ["POST", "/v1/approvals/a2/decide", { decision: "deny" }],
      ["GET", "/v1/approvals/tok", undefined],
    ]);
  });

  it("covers incident CRUD, notes and controls", async () => {
    const { client, calls } = setup();
    await client.incidents.list({ status: "open" });
    await client.incidents.create("Outage", "high");
    await client.incidents.get("i1");
    await client.incidents.update("i1", { status: "resolved" });
    await client.incidents.addNote("i1", "rolled back");
    await client.incidents.delete("i1");
    await client.incidents.controls();
    await client.incidents.setControls({ agents_paused: true });
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["GET", "/v1/incidents?status=open", undefined],
      ["POST", "/v1/incidents", { title: "Outage", severity: "high" }],
      ["GET", "/v1/incidents/i1", undefined],
      ["PATCH", "/v1/incidents/i1", { status: "resolved" }],
      ["POST", "/v1/incidents/i1/notes", { body: "rolled back" }],
      ["DELETE", "/v1/incidents/i1", undefined],
      ["GET", "/v1/incidents/controls", undefined],
      ["PUT", "/v1/incidents/controls", { agents_paused: true }],
    ]);
  });

  it("covers operations, stop jobs and tool switches", async () => {
    const { client, calls } = setup();
    await client.operations.overview();
    await client.operations.stopJobs();
    await client.operations.toolSwitches.list();
    await client.operations.toolSwitches.turnOff({ toolPattern: "slack_*", reason: "drill" });
    await client.operations.toolSwitches.turnOn("s1");
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["GET", "/v1/operations", undefined],
      ["POST", "/v1/operations/stop-jobs", undefined],
      ["GET", "/v1/operations/tool-switches", undefined],
      ["POST", "/v1/operations/tool-switches", { tool_pattern: "slack_*", reason: "drill" }],
      ["DELETE", "/v1/operations/tool-switches/s1", undefined],
    ]);
  });

  it("covers plan and workflow cost estimates", async () => {
    const { client, calls } = setup();
    const agent = client.agent(AGENT);
    await agent.plans.estimate("p1");
    await agent.workflow.estimate();
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", `/v1/agents/${AGENT}/plans/p1/estimate`],
      ["GET", `/v1/agents/${AGENT}/workflow/estimate`],
    ]);
  });

  it("covers policy rules, agent rules and dry run", async () => {
    const { client, calls } = setup();
    await client.policy.list({ scope: "agent", agentId: AGENT });
    await client.policy.create({ name: "n", outcome: "deny", scope: "workspace" });
    await client.policy.update("r1", { enabled: false });
    await client.policy.delete("r1");
    await client.policy.agentRules(AGENT);
    await client.policy.dryRun({ against_no_rules: true });
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", `/v1/policy/rules?scope=agent&agent_id=${AGENT}`],
      ["POST", "/v1/policy/rules"],
      ["PATCH", "/v1/policy/rules/r1"],
      ["DELETE", "/v1/policy/rules/r1"],
      ["GET", `/v1/policy/agents/${AGENT}/rules`],
      ["POST", "/v1/policy/dry-run"],
    ]);
  });
});
