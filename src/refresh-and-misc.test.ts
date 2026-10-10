/** Methods added when the shared OpenAPI spec was refreshed, driven over a recording fetch. */

import { describe, expect, it, vi } from "vitest";
import { createClient } from "./client";

const AGENT = "00000000-0000-4000-8000-000000000001";

function setup() {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetchMock = vi.fn((url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body as string | undefined });
    return Promise.resolve(new Response("{}", { status: 200 }));
  });
  const client = createClient({
    apiKey: "hiro_sk_test",
    baseUrl: "https://api.test",
    fetch: fetchMock as unknown as typeof globalThis.fetch,
  });
  return { client, calls };
}

describe("refreshed-spec methods", () => {
  it("posts a document refresh for agent, workspace and shared documents", async () => {
    const { client, calls } = setup();
    await client.agent(AGENT).knowledge.refresh("d1");
    await client.documents.refresh("d2");
    await client.workspace.knowledge.refresh("d3");
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", `https://api.test/v1/agents/${AGENT}/documents/d1/refresh`],
      ["POST", "https://api.test/v1/documents/d2/refresh"],
      ["POST", "https://api.test/v1/workspace/knowledge/documents/d3/refresh"],
    ]);
  });

  it("reaches risk summary, provider status and code runner requirements", async () => {
    const { client, calls } = setup();
    await client.agent(AGENT).risk.summary();
    await client.catalog.providersStatus();
    await client.codeExec.requirements();
    await client.codeExec.setRequirements({ requirements: "numpy" });
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", `https://api.test/v1/agents/${AGENT}/risk-summary`],
      ["GET", "https://api.test/v1/tenant/providers/status"],
      ["GET", "https://api.test/v1/code-exec/requirements"],
      ["PUT", "https://api.test/v1/code-exec/requirements"],
    ]);
    expect(JSON.parse(calls[3]?.body ?? "{}")).toEqual({ requirements: "numpy" });
  });
});
