import { describe, expect, it, vi } from "vitest";

import { createClient } from "../client";

const AGENT = "00000000-0000-4000-8000-000000000001";
const TEAM = "00000000-0000-4000-8000-000000000002";

function setup() {
  const fetchMock = vi
    .fn()
    .mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
  const client = createClient({
    apiKey: "hiro_sk_test",
    baseUrl: "https://api.test",
    fetch: fetchMock,
  });
  const sent = () =>
    fetchMock.mock.calls.map((call) => {
      const init = call[1] as RequestInit | undefined;
      return [
        init?.method ?? "GET",
        String(call[0]).replace("https://api.test", ""),
        init?.body === undefined ? undefined : (JSON.parse(init.body as string) as unknown),
      ];
    });
  return { client, sent };
}

describe("shared connections and keys", () => {
  it("reaches the workspace, team and agent credential routes", async () => {
    const { client, sent } = setup();
    const keys = client.connectors.keys;
    await keys.all();
    await keys.rotate("openai", { apiKey: "k2", expiresAt: "2027-01-01T00:00:00Z" });
    await keys.setExpiry("openai", null);
    const team = keys.team(TEAM);
    await team.list();
    await team.set("openai", { apiKey: "k", baseUrl: "https://x.test" });
    await team.rotate("openai", { apiKey: "k3", apiSecret: "s" });
    await team.setExpiry("openai", "2027-02-01T00:00:00Z");
    await team.delete("openai");
    const agentKeys = client.agent(AGENT).connections.keys;
    await agentKeys.rotate("openai", { apiKey: "k4" });
    await agentKeys.setExpiry("openai", null);

    const team_ = `/v1/connectors/teams/${TEAM}/keys`;
    const agent_ = `/v1/agents/${AGENT}/integration-keys`;
    expect(sent()).toEqual([
      ["GET", "/v1/connectors/keys/all", undefined],
      [
        "POST",
        "/v1/connectors/keys/openai/rotate",
        { api_key: "k2", expires_at: "2027-01-01T00:00:00Z" },
      ],
      ["PUT", "/v1/connectors/keys/openai/expiry", { expires_at: null }],
      ["GET", team_, undefined],
      ["PUT", `${team_}/openai`, { api_key: "k", base_url: "https://x.test" }],
      ["POST", `${team_}/openai/rotate`, { api_key: "k3", api_secret: "s" }],
      ["PUT", `${team_}/openai/expiry`, { expires_at: "2027-02-01T00:00:00Z" }],
      ["DELETE", `${team_}/openai`, undefined],
      ["POST", `${agent_}/openai/rotate`, { api_key: "k4" }],
      ["PUT", `${agent_}/openai/expiry`, { expires_at: null }],
    ]);
  });

  it("creates, authorizes, updates and removes a shared connection", async () => {
    const { client, sent } = setup();
    const shared = client.connectors.shared;
    await shared.create({ provider: "slack", scope: "workspace", access_token: "t" });
    await shared.authorize("slack", "team", { teamId: TEAM });
    await shared.update("c1", { name: "Support" });
    await shared.delete("c1");
    expect(sent()).toEqual([
      ["POST", "/v1/connectors/shared", { provider: "slack", scope: "workspace", access_token: "t" }],
      ["POST", `/v1/connectors/shared/slack/authorize?scope=team&team_id=${TEAM}`, undefined],
      ["PATCH", "/v1/connectors/shared/c1", { name: "Support" }],
      ["DELETE", "/v1/connectors/shared/c1", undefined],
    ]);
  });
});

describe("skill versions, pins, duplicate and templates", () => {
  it("lists versions and manages pins", async () => {
    const { client, sent } = setup();
    await client.skills.versions("s1");
    const agent = client.agent(AGENT);
    await agent.skillPins.list();
    await agent.skillPins.pin("s1", 2);
    await agent.skillPins.unpin("s1");
    expect(sent()).toEqual([
      ["GET", "/v1/skills/s1/versions", undefined],
      ["GET", `/v1/agents/${AGENT}/skill-pins`, undefined],
      ["PUT", `/v1/agents/${AGENT}/skill-pins/s1`, { version: 2 }],
      ["DELETE", `/v1/agents/${AGENT}/skill-pins/s1`, undefined],
    ]);
  });

  it("duplicates an agent and applies a workflow template", async () => {
    const { client, sent } = setup();
    const agent = client.agent(AGENT);
    await agent.duplicate();
    await agent.workflow.fromTemplate("t1");
    expect(sent()).toEqual([
      ["POST", `/v1/agents/${AGENT}/duplicate`, undefined],
      ["POST", `/v1/agents/${AGENT}/workflow-from-template/t1`, undefined],
    ]);
  });

  it("lists, saves, installs and deletes templates", async () => {
    const { client, sent } = setup();
    await client.templates.list("workflow");
    await client.templates.save(AGENT, "Intake", { kind: "agent", description: "d" });
    await client.templates.install("t1", "Mine");
    await client.templates.install("t1");
    await client.templates.delete("t1");
    expect(sent()).toEqual([
      ["GET", "/v1/workspace-templates?kind=workflow", undefined],
      [
        "POST",
        "/v1/workspace-templates",
        { agent_id: AGENT, name: "Intake", kind: "agent", description: "d" },
      ],
      ["POST", "/v1/workspace-templates/t1/install", { name: "Mine" }],
      ["POST", "/v1/workspace-templates/t1/install", {}],
      ["DELETE", "/v1/workspace-templates/t1", undefined],
    ]);
  });
});
