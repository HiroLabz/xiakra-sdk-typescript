/**
 * Which routes carry `Idempotency-Key`, and which of them the SDK retries.
 *
 * The API reads the header on invoke, stream, resume, workflow execute, document extract
 * and `/v1/chat/completions`. A repeat on the non-streaming routes replays the stored
 * result (409 while the first is still running), so those are stamped and retried; a
 * stream is one attempt, so a caller's key is forwarded and nothing is stamped or retried.
 */

import { describe, expect, it, vi } from "vitest";
import { createAgent, type AgentIdentity } from "./agent";
import { IDEMPOTENCY_HEADER } from "./constants";
import { HiroError } from "./errors";
import { honoursIdempotency, isReplayable, type ClientConfig } from "./http";

const AGENT_ID = "3f1a6c22-0000-4000-8000-000000000001";
const identity: AgentIdentity = { id: AGENT_ID, slug: "support-bot", name: "Support Agent" };
const TARGET = { conversation: "c_1", thread: "t_1" };
const FRAMES =
  'event: result\r\ndata: {"status":"completed"}\r\n\r\nevent: done\r\ndata: {}\r\n\r\n';

type FetchMock = ReturnType<typeof vi.fn>;

const json = (status = 200) => new Response("{}", { status });
const sse = (status = 200) => new Response(status === 200 ? FRAMES : "{}", { status });

function agentWith(fetchMock: FetchMock) {
  const config: ClientConfig = {
    apiKey: "k",
    baseUrl: "https://api.test",
    product: "hiro-console",
    fetch: fetchMock,
    retryDelayMs: 0,
  };
  return createAgent(identity, config);
}

function keyOf(fetchMock: FetchMock, call = 0): string | undefined {
  const init = fetchMock.mock.calls[call]?.[1] as RequestInit;
  return (init.headers as Record<string, string>)[IDEMPOTENCY_HEADER];
}

function urlOf(fetchMock: FetchMock, call = 0): string {
  return String(fetchMock.mock.calls[call]?.[0]);
}

describe("resume", () => {
  it("forwards the caller's key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json());
    await agentWith(fetchMock).resume(TARGET, "yes", { idempotencyKey: "mine" });
    expect(keyOf(fetchMock)).toBe("mine");
  });

  it("is stamped, and a retry after a 503 carries the same key", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(503)).mockResolvedValueOnce(json());
    await agentWith(fetchMock).resume(TARGET, "yes");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(keyOf(fetchMock, 0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(fetchMock, 1)).toBe(keyOf(fetchMock, 0));
  });
});

describe("workflow.execute", () => {
  it("forwards the caller's key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json());
    await agentWith(fetchMock).workflow.execute({ message: "go" }, { idempotencyKey: "mine" });
    expect(urlOf(fetchMock)).toBe(`https://api.test/v1/agents/${AGENT_ID}/workflow/execute`);
    expect(keyOf(fetchMock)).toBe("mine");
  });

  it("is stamped and retried under one key", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(503)).mockResolvedValueOnce(json());
    await agentWith(fetchMock).workflow.execute({ message: "go" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(keyOf(fetchMock, 1)).toBe(keyOf(fetchMock, 0));
  });

  it("gets no automatic key on a store: false body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json());
    await agentWith(fetchMock).workflow.execute({ store: false });
    expect(keyOf(fetchMock)).toBeUndefined();
  });

  it("does not stamp the other workflow writes", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json());
    await agentWith(fetchMock).workflow.validate();
    expect(keyOf(fetchMock)).toBeUndefined();
  });
});

describe("stream", () => {
  async function read(stream: AsyncIterable<{ event: string }>): Promise<string[]> {
    const names: string[] = [];
    for await (const frame of stream) names.push(frame.event);
    return names;
  }

  it("forwards the caller's key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sse());
    const names = await read(agentWith(fetchMock).stream("hi", { idempotencyKey: "mine" }));
    expect(names).toEqual(["result", "done"]);
    expect(keyOf(fetchMock)).toBe("mine");
  });

  it("sends no key of its own", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sse());
    await read(agentWith(fetchMock).stream("hi"));
    expect(keyOf(fetchMock)).toBeUndefined();
  });

  it("is not retried when it fails to open", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sse(503));
    await expect(
      read(agentWith(fetchMock).stream("hi", { idempotencyKey: "mine" }))
    ).rejects.toBeInstanceOf(HiroError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("still sends a key the caller passes with store: false, for the API to refuse", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sse(422));
    await expect(
      read(agentWith(fetchMock).stream("hi", { store: false, idempotencyKey: "mine" }))
    ).rejects.toBeInstanceOf(HiroError);
    expect(keyOf(fetchMock)).toBe("mine");
  });
});

describe("the route list", () => {
  it("matches the API's replaying routes and nothing else", () => {
    const keyed = { [IDEMPOTENCY_HEADER]: "k" };
    for (const path of [
      "/v1/agent/invoke",
      "/v1/agent/resume",
      "/v1/documents/extract",
      `/v1/agents/${AGENT_ID}/workflow/execute?x=1`,
    ]) {
      expect(honoursIdempotency(path)).toBe(true);
      expect(isReplayable("POST", path, keyed)).toBe(true);
    }
    for (const path of [
      "/v1/agent/stream",
      "/v1/agents/a/workflow/executions",
      "/v1/agents/a/b/workflow/execute",
    ]) {
      expect(honoursIdempotency(path)).toBe(false);
      expect(isReplayable("POST", path, keyed)).toBe(false);
    }
  });
});
