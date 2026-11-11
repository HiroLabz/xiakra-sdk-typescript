import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { createClient } from "../client";
import { decodeFilters, encodeFilters, filterParam, where } from "../run-filters";

const AGENT = "00000000-0000-4000-8000-000000000001";
const FIXTURE = resolve(__dirname, "../../../../apps/api/tests/fixtures/log_filters.json");

function setup(body: unknown = {}, status = 200) {
  const fetchMock = vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(
        status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status })
      )
    );
  const client = createClient({ apiKey: "hiro_sk_test", baseUrl: "https://api.test", fetch: fetchMock });
  const sent = () =>
    fetchMock.mock.calls.map((call) => {
      const init = call[1] as RequestInit | undefined;
      return {
        method: init?.method ?? "GET",
        url: new URL(String(call[0])),
        body: init?.body === undefined ? undefined : (JSON.parse(init.body as string) as unknown),
      };
    });
  return { client, sent };
}

describe("run filters", () => {
  it.skipIf(!existsFixture())("match the API's parity fixture", () => {
    const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
      cases: { filters: { field: string; op: string; value?: unknown }[]; url: string }[];
    };
    const cases = fixture.cases;
    expect(cases.length).toBeGreaterThan(0);
    for (const item of cases) {
      expect(encodeFilters(item.filters)).toBe(item.url);
      expect(encodeFilters(decodeFilters(item.url))).toBe(item.url);
    }
  });

  it("have one wire form whatever they were written as", () => {
    const conditions = [where("status", "is", "error"), where("tags", "is_empty")];
    expect(JSON.parse(filterParam(conditions) ?? "")).toEqual(conditions);
    expect(filterParam("status~is~error;tags~is_empty~")).toBe(filterParam(conditions));
    expect(filterParam([])).toBeUndefined();
    expect(() => decodeFilters("status-is-error")).toThrow();
  });
});

function existsFixture(): boolean {
  try {
    readFileSync(FIXTURE);
    return true;
  } catch {
    return false;
  }
}

describe("agent.runs", () => {
  it("searches one agent with the filter, text and sort", async () => {
    const { client, sent } = setup({ items: [], total: 0 });
    await client.agent(AGENT).runs.search("status~is~error;cost_usd~gt~0.02", {
      text: "refund",
      sort: "cost_usd",
      limit: 5,
    });
    const url = sent()[0]!.url;
    expect(url.pathname).toBe("/v1/observability/runs");
    expect(url.searchParams.get("agent_id")).toBe(AGENT);
    expect(JSON.parse(url.searchParams.get("filter") ?? "")).toEqual([
      { field: "status", op: "is", value: "error" },
      { field: "cost_usd", op: "gt", value: "0.02" },
    ]);
    expect(url.searchParams.get("search")).toBe("refund");
    expect(url.searchParams.get("limit")).toBe("5");
  });

  it("exports with steps and imports the document back", async () => {
    const { client, sent } = setup({ imported: [], skipped: [], failed: [] });
    const runs = client.agent(AGENT).runs;
    await runs.export([where("tags", "contains", "vip")], { runIds: ["a", "b"], steps: true });
    await runs.importRuns({ runs: [{ id: "r1" }] });
    const [exported, imported] = sent();
    expect(exported!.url.pathname).toBe("/v1/observability/runs/export");
    expect(exported!.url.searchParams.get("include")).toBe("steps");
    expect(exported!.url.searchParams.get("run_ids")).toBe("a,b");
    expect(exported!.url.searchParams.get("format")).toBe("json");
    expect(imported!.method).toBe("POST");
    expect(imported!.url.pathname).toBe("/v1/observability/runs:import");
    expect(imported!.body).toEqual({ runs: [{ id: "r1" }] });
  });
});

describe("feedback.score", () => {
  it("posts a score to the agent with only the targets given", async () => {
    const { client, sent } = setup();
    await client.agent(AGENT).feedback.score("cfg1", 4, { runId: "run1", comment: "good" });
    expect(sent()[0]!.url.pathname).toBe(`/v1/agents/${AGENT}/trace-feedback`);
    expect(sent()[0]!.body).toEqual({ config_id: "cfg1", value: 4, run_id: "run1", comment: "good" });
  });
});

describe("agent.playground", () => {
  it("polls for a turn and answers it with only what is given", async () => {
    const { client, sent } = setup({ turn_id: "t1" });
    const playground = client.agent(AGENT).playground;
    await playground.next();
    await playground.answer("t1", { reply: "Shipped", latencyMs: 12 });
    const [polled, answered] = sent();
    expect(polled!.url.pathname).toBe(`/v1/agents/${AGENT}/playground-runs/next`);
    expect(answered!.url.pathname).toBe(`/v1/agents/${AGENT}/playground-runs/t1/answer`);
    expect(answered!.body).toEqual({ reply: "Shipped", latency_ms: 12 });
  });

  it("gives undefined when nothing is waiting", async () => {
    const { client } = setup(undefined, 204);
    expect(await client.agent(AGENT).playground.next()).toBeUndefined();
  });
});
