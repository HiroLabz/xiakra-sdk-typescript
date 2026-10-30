/**
 * What a handle says about which agent it is, and which conversation a turn joins.
 *
 * Both contracts were invisible to the rest of this package: the agent selector is a
 * header, so a test that only reads request *bodies* cannot see it, and
 * `newConversation` had no SDK surface at all — omitting a conversation id rejoined one
 * immortal thread forever.
 */

import { describe, expect, it, vi } from "vitest";
import { createAgent, type AgentIdentity } from "./agent";
import { createClient } from "./client";
import { AGENT_SELECTOR_HEADER, IDEMPOTENCY_HEADER } from "./constants";
import type { ClientConfig } from "./http";

const AGENT_ID = "3f1a6c22-0000-4000-8000-000000000001";
const BASE_URL = "https://api.test";
const API_KEY = "k";

const identity: AgentIdentity = { id: AGENT_ID, slug: "support-bot", name: "Support Agent" };

type FetchMock = ReturnType<typeof vi.fn>;

function jsonFetch(payload: unknown = {}): FetchMock {
  return vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
}

function configWith(fetchMock: FetchMock): ClientConfig {
  return { apiKey: API_KEY, baseUrl: BASE_URL, product: "hiro-console", fetch: fetchMock };
}

function headersOf(fetchMock: FetchMock): Record<string, string> {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
  return init.headers as Record<string, string>;
}

function bodyOf(fetchMock: FetchMock): Record<string, unknown> {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

describe("the agent selector header", () => {
  it("names the agent on every charged call a handle makes", async () => {
    const cases: ((fetchMock: FetchMock) => Promise<unknown>)[] = [
      (fetchMock) => createAgent(identity, configWith(fetchMock)).run("hi"),
      (fetchMock) => createAgent(identity, configWith(fetchMock)).fill("description", "a bot"),
      (fetchMock) =>
        createAgent(identity, configWith(fetchMock)).knowledge.extract({
          file: "total: 42",
          schema: "invoice",
        }),
    ];
    for (const call of cases) {
      const fetchMock = jsonFetch({ content: "x" });
      await call(fetchMock);
      expect(headersOf(fetchMock)[AGENT_SELECTOR_HEADER]).toBe(AGENT_ID);
    }
  });

  it("names it on the control plane too, though the URL already does", async () => {
    const fetchMock = jsonFetch({ id: AGENT_ID });
    await createAgent(identity, configWith(fetchMock)).config();
    expect(headersOf(fetchMock)[AGENT_SELECTOR_HEADER]).toBe(AGENT_ID);
  });

  it("carries it on a stream, whose body already agrees with it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("event: done\r\ndata: {}\r\n\r\n", { status: 200 }));
    const agent = createAgent(identity, configWith(fetchMock));
    for await (const _frame of agent.stream("hi")) void _frame;
    expect(headersOf(fetchMock)[AGENT_SELECTOR_HEADER]).toBe(AGENT_ID);
  });

  it("leaves a workspace call unattributed, including the same extract route", async () => {
    const cases: ((client: ReturnType<typeof createClient>) => Promise<unknown>)[] = [
      (client) => client.documents.extract({ file: "total: 42", schema: "invoice" }),
      (client) => client.memory.ingest({ items: [] }),
    ];
    for (const call of cases) {
      const fetchMock = jsonFetch();
      await call(createClient(configWith(fetchMock)));
      expect(headersOf(fetchMock)[AGENT_SELECTOR_HEADER]).toBeUndefined();
    }
  });

  it("keeps a caller's own client headers beside it", async () => {
    const fetchMock = jsonFetch();
    const client = createClient({ ...configWith(fetchMock), headers: { "X-Trace": "t_1" } });
    await client.agent(AGENT_ID).run("hi");
    expect(headersOf(fetchMock)["X-Trace"]).toBe("t_1");
    expect(headersOf(fetchMock)[AGENT_SELECTOR_HEADER]).toBe(AGENT_ID);
  });
});

describe("the conversation a turn joins", () => {
  it("asks for a fresh one on the body", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi", { newConversation: true });
    expect(bodyOf(fetchMock).new_conversation).toBe(true);
  });

  it("asks for nothing on an ordinary turn, so an older API still answers", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi");
    expect(bodyOf(fetchMock)).not.toHaveProperty("new_conversation");
  });

  it("says on the body when a run must not be kept", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi", { store: false });
    expect(bodyOf(fetchMock).store).toBe(false);
  });

  it("sends no automatic Idempotency-Key when a run must not be kept", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi", { store: false });
    expect(headersOf(fetchMock)).not.toHaveProperty(IDEMPOTENCY_HEADER);
  });

  it("still gives an ordinary turn an automatic Idempotency-Key", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi");
    expect(headersOf(fetchMock)[IDEMPOTENCY_HEADER]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("still sends a key the caller passes with store: false, for the API to refuse", async () => {
    const fetchMock = jsonFetch();
    const options = { store: false, idempotencyKey: "mine" };
    await createAgent(identity, configWith(fetchMock)).run("hi", options);
    expect(headersOf(fetchMock)[IDEMPOTENCY_HEADER]).toBe("mine");
  });

  it("leaves store to the API default on an ordinary turn", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi");
    expect(bodyOf(fetchMock)).not.toHaveProperty("store");
  });

  it("sends the session under the field conversation resolution reads", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi", { session: "sess_1" });
    expect(bodyOf(fetchMock).session_id).toBe("sess_1");
  });

  it("refuses to type-check a turn that names one and asks for the other", async () => {
    const fetchMock = jsonFetch();
    await createAgent(identity, configWith(fetchMock)).run("hi", {
      conversation: "cnv_1",
      // @ts-expect-error — the API answers 422; the union says so before the request.
      newConversation: true,
    });
    expect(bodyOf(fetchMock).conversation_id).toBe("cnv_1");
  });
});
