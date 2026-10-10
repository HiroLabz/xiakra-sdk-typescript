/** `schema`, `tools` and `knowledge` on a run: what each handle method puts on the wire. */

import { describe, expect, it, vi } from "vitest";
import { createAgent, type AgentIdentity } from "./agent";
import type { ClientConfig } from "./http";

const AGENT_ID = "3f1a6c22-0000-4000-8000-000000000001";
const BASE_URL = "https://api.test";
const INVOICE_SCHEMA = {
  type: "object",
  properties: { number: { type: "string" } },
  required: ["number"],
};

const identity: AgentIdentity = { id: AGENT_ID, slug: "support-bot", name: "Support Agent" };
const defaulted: AgentIdentity = { ...identity, defaultOutputSchema: "ticket" };

type FetchMock = ReturnType<typeof vi.fn>;

function jsonFetch(payload: unknown = {}): FetchMock {
  return vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
}

function configWith(fetchMock: FetchMock): ClientConfig {
  return { apiKey: "k", baseUrl: BASE_URL, product: "hiro-console", fetch: fetchMock };
}

function bodyOf(fetchMock: FetchMock): Record<string, unknown> {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

describe("run fields", () => {
  it("sends a schema name as output_schema", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi", { schema: "invoice" });
    const body = bodyOf(fetchMock);
    expect(body.output_schema).toBe("invoice");
    expect(body).not.toHaveProperty("output_schema_inline");
  });

  it("sends a JSON Schema inline and drops the default name", async () => {
    const fetchMock = jsonFetch({ status: "completed", output: { number: "INV-1" } });
    const output = await createAgent(defaulted, configWith(fetchMock)).ask("hi", {
      schema: INVOICE_SCHEMA,
    });
    const body = bodyOf(fetchMock);
    expect(output).toEqual({ number: "INV-1" });
    expect(body.output_schema_inline).toEqual(INVOICE_SCHEMA);
    expect(body).not.toHaveProperty("output_schema");
  });

  it("keeps the generated default when no schema is given", async () => {
    const fetchMock = jsonFetch();
    await createAgent(defaulted, configWith(fetchMock)).run("hi");
    expect(bodyOf(fetchMock).output_schema).toBe("ticket");
  });

  it("sends tools as capabilities and knowledge as given", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi", {
      tools: ["document_search"],
      knowledge: { top_k: 8, document_ids: ["d1"] },
    });
    const body = bodyOf(fetchMock);
    expect(body.capabilities).toEqual(["document_search"]);
    expect(body.knowledge).toEqual({ top_k: 8, document_ids: ["d1"] });
  });

  it("sends no selection when no tools are given", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi");
    const body = bodyOf(fetchMock);
    expect(body).not.toHaveProperty("capabilities");
    expect(body).not.toHaveProperty("knowledge");
  });

  it("carries the same fields on a resume", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).resume(
      { conversation: "c1", thread: "t1" },
      "yes",
      { schema: INVOICE_SCHEMA, tools: ["web_search"] }
    );
    const body = bodyOf(fetchMock);
    expect(body.output_schema_inline).toEqual(INVOICE_SCHEMA);
    expect(body.capabilities).toEqual(["web_search"]);
  });
});
