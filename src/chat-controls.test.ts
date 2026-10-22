import { describe, expect, it, vi } from "vitest";
import { createAgent, createIsolatedAgent, type AgentIdentity } from "./agent";
import { createClient } from "./client";
import { HiroError, IsolationError, NotFoundError, StreamNotStartedError } from "./errors";
import type { ClientConfig } from "./http";

const AGENT_ID = "3f1a6c22-0000-4000-8000-000000000001";
const RUN_ID = "9b2d4e10-0000-4000-8000-0000000000aa";
const BASE = "https://api.test";
const CONVERSATION = "c_1";
const REPLY = "m_reply";
const QUESTION = "m_question";
const FORK = {
  conversation_id: CONVERSATION,
  message: "Where is order 4471?",
  user_message_id: QUESTION,
  messages: [{ id: QUESTION, role: "user", sibling_ids: [QUESTION] }],
};
const BRANCH = { conversation_id: CONVERSATION, messages: [{ id: REPLY, sibling_index: 0 }] };
const STOPPED = { run_id: RUN_ID, stopping: true };
const FRAMES = [
  `event: status\r\ndata: {"status":"running","run_id":"${RUN_ID}"}\r\n\r\n`,
  'event: token\r\ndata: {"text":"Your order"}\r\n\r\n',
  'event: result\r\ndata: {"status":"stopped","message":"Your order"}\r\n\r\n',
  "event: done\r\ndata: {}\r\n\r\n",
];

const identity: AgentIdentity = { id: AGENT_ID, slug: "support-bot", name: "Support Agent" };

type Route = { status?: number; json?: unknown; frames?: string[] };

function sse(frames: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function router(routes: Record<string, Route>) {
  return vi.fn((...args: [RequestInfo | URL, RequestInit?]) => {
    const path = urlOf(args[0]).replace(BASE, "").split("?")[0] ?? "";
    const route = routes[path];
    if (route === undefined) return Promise.resolve(new Response("{}", { status: 599 }));
    if (route.frames !== undefined) return Promise.resolve(sse(route.frames));
    return Promise.resolve(
      new Response(JSON.stringify(route.json ?? {}), { status: route.status ?? 200 })
    );
  });
}

function configWith(fetchMock: ReturnType<typeof vi.fn>): ClientConfig {
  return { apiKey: "k", baseUrl: BASE, product: "hiro-console", fetch: fetchMock, retryDelayMs: 0 };
}

function paths(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map((call) => String(call[0]).replace(BASE, ""));
}

function bodyAt(fetchMock: ReturnType<typeof vi.fn>, index: number): Record<string, unknown> {
  const init = fetchMock.mock.calls[index]?.[1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

const conversationPath = (action: string) => `/v1/conversations/${CONVERSATION}/${action}`;
const stopPath = `/v1/agent/stream/${RUN_ID}/stop`;

describe("conversation branches", () => {
  it("regenerates with the user mapped to a principal", async () => {
    const fetchMock = router({ [conversationPath("regenerate")]: { json: FORK } });
    const agent = createAgent(identity, configWith(fetchMock));
    const fork = await agent.conversations.regenerate(CONVERSATION, REPLY, { user: "u_123" });
    expect(paths(fetchMock)).toEqual([conversationPath("regenerate")]);
    expect(bodyAt(fetchMock, 0)).toEqual({
      message_id: REPLY,
      principal: { kind: "user", id: "u_123" },
    });
    expect(fork.message).toBe(FORK.message);
  });

  it("sends no principal when no end user is named", async () => {
    const fetchMock = router({ [conversationPath("regenerate")]: { json: FORK } });
    await createAgent(identity, configWith(fetchMock)).conversations.regenerate(CONVERSATION, REPLY);
    expect(bodyAt(fetchMock, 0)).toEqual({ message_id: REPLY });
  });

  it("edits with the new content and an explicit principal", async () => {
    const fetchMock = router({ [conversationPath("edit")]: { json: FORK } });
    const principal = { kind: "visitor" as const, id: "v_9" };
    await createAgent(identity, configWith(fetchMock)).conversations.edit(
      CONVERSATION,
      QUESTION,
      "new text",
      { user: "ignored", principal }
    );
    expect(bodyAt(fetchMock, 0)).toEqual({ message_id: QUESTION, content: "new text", principal });
  });

  it("switches through the branch route and returns the new branch", async () => {
    const fetchMock = router({ [conversationPath("branch")]: { json: BRANCH } });
    const branch = await createAgent(identity, configWith(fetchMock)).conversations.switch(
      CONVERSATION,
      REPLY,
      { user: "u_123" }
    );
    expect(bodyAt(fetchMock, 0).message_id).toBe(REPLY);
    expect(branch).toEqual(BRANCH);
  });

  it("reads the active branch from the agent handle", async () => {
    const fetchMock = router({ [conversationPath("messages")]: { json: [{ id: REPLY }] } });
    const messages = await createAgent(identity, configWith(fetchMock)).conversations.messages(
      CONVERSATION,
      { limit: 10 }
    );
    expect(urlOf(fetchMock.mock.calls[0]?.[0] as string)).toBe(
      `${BASE}${conversationPath("messages")}?limit=10`
    );
    expect(messages[0]?.id).toBe(REPLY);
  });

  it("carries the same calls on the workspace namespace", async () => {
    const fetchMock = router({ [conversationPath("regenerate")]: { json: FORK } });
    const client = createClient({ apiKey: "k", baseUrl: BASE, fetch: fetchMock });
    await client.conversations.regenerate(CONVERSATION, REPLY, { user: "u_1" });
    expect(bodyAt(fetchMock, 0).principal).toEqual({ kind: "user", id: "u_1" });
  });
});

describe("fork then run", () => {
  it("regenerates by forking first and then running the returned message", async () => {
    const fetchMock = router({
      [conversationPath("regenerate")]: { json: FORK },
      "/v1/agent/invoke": { json: { status: "completed", message: "Shipped." } },
    });
    const agent = createAgent(identity, configWith(fetchMock));
    const result = await agent.regenerate(CONVERSATION, REPLY, { user: "u_123", model: "fast" });
    expect(paths(fetchMock)).toEqual([conversationPath("regenerate"), "/v1/agent/invoke"]);
    const run = bodyAt(fetchMock, 1);
    expect(run.message).toBe(FORK.message);
    expect(run.conversation_id).toBe(CONVERSATION);
    expect(run.principal).toEqual({ kind: "user", id: "u_123" });
    expect(run.model).toBe("fast");
    expect(result.message).toBe("Shipped.");
  });

  it("edits by forking with the new content and then running", async () => {
    const fetchMock = router({
      [conversationPath("edit")]: { json: FORK },
      "/v1/agent/invoke": { json: { status: "completed" } },
    });
    await createAgent(identity, configWith(fetchMock)).edit(CONVERSATION, QUESTION, "4472?");
    expect(paths(fetchMock)).toEqual([conversationPath("edit"), "/v1/agent/invoke"]);
    expect(bodyAt(fetchMock, 0)).toEqual({ message_id: QUESTION, content: "4472?" });
  });

  it("streams a regenerated answer after the fork", async () => {
    const fetchMock = router({
      [conversationPath("regenerate")]: { json: FORK },
      "/v1/agent/stream": { frames: FRAMES },
    });
    const stream = createAgent(identity, configWith(fetchMock)).regenerateStream(
      CONVERSATION,
      REPLY
    );
    const seen: string[] = [];
    for await (const frame of stream) seen.push(frame.event);
    expect(paths(fetchMock)).toEqual([conversationPath("regenerate"), "/v1/agent/stream"]);
    expect(bodyAt(fetchMock, 1).conversation_id).toBe(CONVERSATION);
    expect(seen).toEqual(["status", "token", "result", "done"]);
    expect(stream.runId).toBe(RUN_ID);
  });

  it("streams an edited answer after the fork and can stop it", async () => {
    const fetchMock = router({
      [conversationPath("edit")]: { json: FORK },
      "/v1/agent/stream": { frames: FRAMES },
      [stopPath]: { status: 202, json: STOPPED },
    });
    const stream = createAgent(identity, configWith(fetchMock)).editStream(
      CONVERSATION,
      QUESTION,
      "new",
      { user: "u_1" }
    );
    await stream.next();
    expect(await stream.stop()).toEqual(STOPPED);
    expect(paths(fetchMock)).toEqual([conversationPath("edit"), "/v1/agent/stream", stopPath]);
  });

  it("refuses to fork for an isolated agent without an end user", () => {
    const fetchMock = router({});
    const agent = createIsolatedAgent(identity, configWith(fetchMock));
    const blank = {} as Parameters<typeof agent.regenerate>[2];
    expect(() => agent.regenerateStream(CONVERSATION, REPLY, blank)).toThrow(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an isolated regenerate before any request", async () => {
    const fetchMock = router({});
    const agent = createIsolatedAgent(identity, configWith(fetchMock));
    const blank = {} as Parameters<typeof agent.regenerate>[2];
    await expect(agent.regenerate(CONVERSATION, REPLY, blank)).rejects.toThrow(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("stopping a stream", () => {
  it("records the run id from the status frame and stops it", async () => {
    const fetchMock = router({
      "/v1/agent/stream": { frames: FRAMES },
      [stopPath]: { status: 202, json: STOPPED },
    });
    const stream = createAgent(identity, configWith(fetchMock)).stream("where is my order?");
    const first = await stream.next();
    expect(first.done === true ? undefined : first.value.event).toBe("status");
    expect(stream.runId).toBe(RUN_ID);
    expect(await stream.stop()).toEqual(STOPPED);
    const init = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(init.method).toBe("POST");
    const rest: string[] = [];
    for await (const frame of stream) rest.push(frame.event);
    expect(rest).toEqual(["token", "result", "done"]);
    expect(stream.result?.status).toBe("stopped");
    expect(stream.result?.message).toBe("Your order");
  });

  it("refuses to stop before the status frame, without a request", async () => {
    const fetchMock = router({});
    const stream = createAgent(identity, configWith(fetchMock)).stream("hi");
    await expect(stream.stop()).rejects.toBeInstanceOf(StreamNotStartedError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops by run id, and a finished run is not found", async () => {
    const ok = router({ [stopPath]: { status: 202, json: STOPPED } });
    expect(await createAgent(identity, configWith(ok)).stopStream(RUN_ID)).toEqual(STOPPED);
    const gone = router({
      [stopPath]: { status: 404, json: { error: { code: "not_found", message: "No stream." } } },
    });
    await expect(createAgent(identity, configWith(gone)).stopStream(RUN_ID)).rejects.toBeInstanceOf(
      NotFoundError
    );
  });

  it("keeps a plain for-await loop over stream unchanged", async () => {
    const fetchMock = router({ "/v1/agent/stream": { frames: FRAMES } });
    const seen: string[] = [];
    for await (const frame of createAgent(identity, configWith(fetchMock)).stream("hi")) {
      seen.push(frame.event);
    }
    expect(seen).toEqual(["status", "token", "result", "done"]);
  });
});

describe("steering a running reply", () => {
  const steerPath = "/v1/agent/steer";

  it("posts the message for the conversation with the user as a principal", async () => {
    const fetchMock = router({ [steerPath]: { status: 202, json: { queued: true } } });
    const agent = createAgent(identity, configWith(fetchMock));
    expect(await agent.steer(CONVERSATION, "also check order 4472", { user: "u_123" })).toEqual({
      queued: true,
    });
    expect(paths(fetchMock)).toEqual([steerPath]);
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).method).toBe("POST");
    expect(bodyAt(fetchMock, 0)).toEqual({
      conversation_id: CONVERSATION,
      message: "also check order 4472",
      principal: { kind: "user", id: "u_123" },
    });
  });

  it("sends no principal when no end user is named", async () => {
    const fetchMock = router({ [steerPath]: { json: { queued: true } } });
    await createAgent(identity, configWith(fetchMock)).steer(CONVERSATION, "and the refund?");
    expect(bodyAt(fetchMock, 0)).toEqual({ conversation_id: CONVERSATION, message: "and the refund?" });
  });

  it("surfaces no_run so the caller can send it as a normal message", async () => {
    const fetchMock = router({
      [steerPath]: { status: 409, json: { error: { code: "no_run", message: "Nothing is running." } } },
    });
    const error = await createAgent(identity, configWith(fetchMock))
      .steer(CONVERSATION, "hi")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HiroError);
    expect((error as HiroError).status).toBe(409);
    expect((error as HiroError).code).toBe("no_run");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an isolated steer without an end user before any request", async () => {
    const fetchMock = router({});
    const agent = createIsolatedAgent(identity, configWith(fetchMock));
    const blank = {} as Parameters<typeof agent.steer>[2];
    await expect(agent.steer(CONVERSATION, "hi", blank)).rejects.toThrow(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
