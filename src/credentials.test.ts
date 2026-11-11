import { format, inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { createClient } from "./client";
import { agentConfig } from "./http";

const SENTINEL = "sk_test_SENTINEL_12345";
const AGENT_ID = "3f1a6c22-0000-4000-8000-000000000001";

function build(response: () => Response) {
  const fetchMock = vi.fn(() => Promise.resolve(response()));
  const client = createClient({ apiKey: SENTINEL, baseUrl: "https://api.test", fetch: fetchMock, maxRetries: 0 });
  return { client, fetchMock };
}

function printed(subject: unknown): string[] {
  return [
    inspect(subject, { depth: null }),
    inspect(subject, { depth: null, showHidden: false }),
    JSON.stringify(subject),
    `${JSON.stringify(subject)}`,
    format("%o", subject),
    format("%O", subject),
  ];
}

function sentHeaders(fetchMock: ReturnType<typeof vi.fn>): Record<string, string> {
  return (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
}

describe("the client never prints the API key", () => {
  it("keeps the key out of the client, its config and each resource", () => {
    const { client } = build(() => new Response("{}"));
    const targets: unknown[] = [client, client.config, client.raw, client.agent(AGENT_ID)];
    for (const value of Object.values(client)) if (typeof value === "object" && value !== null) targets.push(value);
    for (const target of targets) {
      for (const text of printed(target)) expect(text).not.toContain(SENTINEL);
    }
    expect(`${JSON.stringify(client)}`).not.toContain(SENTINEL);
  });

  it("keeps the key readable for the SDK and out of the enumerable keys", () => {
    const { client } = build(() => new Response("{}"));
    expect(client.config.apiKey).toBe(SENTINEL);
    expect(Object.keys(client.config)).not.toContain("apiKey");
    expect(Object.keys(agentConfig(client.config, AGENT_ID))).not.toContain("apiKey");
    expect(agentConfig(client.config, AGENT_ID).apiKey).toBe(SENTINEL);
  });

  it("keeps the key out of the error a failed call throws", async () => {
    const { client } = build(() => new Response(JSON.stringify({ error: { code: "not_found", message: "Gone." } }), { status: 404 }));
    const error = await client.raw.get("/v1/agents").then(
      () => null,
      (caught: unknown) => caught as Error
    );
    expect(error).toBeInstanceOf(Error);
    expect(inspect(error, { depth: null })).not.toContain(SENTINEL);
    expect(error?.stack ?? "").not.toContain(SENTINEL);
  });

  it("still sends the key as a bearer token, also through an agent handle", async () => {
    const first = build(() => new Response("{}", { status: 200 }));
    await first.client.raw.get("/v1/agents");
    expect(sentHeaders(first.fetchMock).Authorization).toBe(`Bearer ${SENTINEL}`);
    const second = build(() => new Response("{}", { status: 200 }));
    const handle = createClient({ apiKey: SENTINEL, baseUrl: "https://api.test", fetch: second.fetchMock }).agent(AGENT_ID);
    await handle.ask("hi").catch(() => undefined);
    expect(second.fetchMock).toHaveBeenCalled();
    expect(sentHeaders(second.fetchMock).Authorization).toBe(`Bearer ${SENTINEL}`);
  });
});
