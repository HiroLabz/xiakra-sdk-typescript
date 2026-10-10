import { describe, expect, it, vi } from "vitest";
import {
  createAgent,
  createIsolatedAgent,
  type AgentIdentity,
  type IsolatedRunOptions,
} from "./agent";
import { AbortError, IsolationError, TimeoutError } from "./errors";
import type { ClientConfig } from "./http";

const AGENT_ID = "3f1a6c22-0000-4000-8000-000000000001";

const identity: AgentIdentity = {
  id: AGENT_ID,
  slug: "support-bot",
  name: "Support Agent",
  defaultOutputSchema: "reply",
};

function jsonFetch(payload: unknown): ReturnType<typeof vi.fn> {
  return vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
}

function configWith(fetchMock: ReturnType<typeof vi.fn>): ClientConfig {
  return { apiKey: "k", baseUrl: "https://api.test", product: "hiro-console", fetch: fetchMock };
}

function bodyOf(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

function urlOf(fetchMock: ReturnType<typeof vi.fn>): string {
  return fetchMock.mock.calls[0]?.[0] as string;
}

describe("agent facade", () => {
  it("exposes the resolved runtime manifest with an explicit source", async () => {
    const fetchMock = jsonFetch({ source: "draft", publishable: true });
    const manifest = await createAgent(identity, configWith(fetchMock)).runtimeManifest("draft");
    expect(manifest).toEqual({ source: "draft", publishable: true });
    expect(urlOf(fetchMock)).toBe(
      `https://api.test/v1/agents/${AGENT_ID}/runtime-manifest?source=draft`
    );
  });

  it("keeps spec authoring on the governed draft endpoints", async () => {
    const fetchMock = jsonFetch({ dirty: true });
    const handle = createAgent(identity, configWith(fetchMock));
    await handle.spec.saveDraft("kind: Agent");
    expect(urlOf(fetchMock)).toBe(`https://api.test/v1/agents/${AGENT_ID}/spec/draft`);
    expect(bodyOf(fetchMock)).toEqual({ document: "kind: Agent", format: null });
  });

  it("exports the spec with every query option", async () => {
    const fetchMock = jsonFetch({ document: "kind: Agent" });
    const handle = createAgent(identity, configWith(fetchMock));
    await handle.spec.get({ format: "json", source: "version", version: 2 });
    expect(urlOf(fetchMock)).toBe(
      `https://api.test/v1/agents/${AGENT_ID}/spec?format=json&source=version&version=2` +
        "&include_sample_documents=false&licence=proprietary"
    );
  });

  it("sends the agent id, never the slug", async () => {
    const fetchMock = jsonFetch({ output: { answer: "yes" } });
    await createAgent(identity, configWith(fetchMock)).ask("hi");
    const body = bodyOf(fetchMock);
    expect(body.agent_id).toBe(AGENT_ID);
    expect(JSON.stringify(body)).not.toContain("support-bot");
    expect(JSON.stringify(body)).not.toContain("Support Agent");
  });

  it("sends the product the API key is issued for", async () => {
    const fetchMock = jsonFetch({ output: {} });
    await createAgent(identity, configWith(fetchMock)).ask("hi");
    expect(bodyOf(fetchMock).product).toBe("hiro-console");
  });

  it("passes the end user through as the principal the API expects", async () => {
    const fetchMock = jsonFetch({ output: {} });
    await createAgent(identity, configWith(fetchMock)).ask("hi", { user: "u_123" });
    expect(bodyOf(fetchMock).principal).toEqual({ kind: "user", id: "u_123" });
  });

  it("asks for the agent's default output schema unless the caller names one", async () => {
    const fetchMock = jsonFetch({ output: {} });
    await createAgent(identity, configWith(fetchMock)).ask("hi");
    expect(bodyOf(fetchMock).output_schema).toBe("reply");

    const override = jsonFetch({ output: {} });
    await createAgent(identity, configWith(override)).ask("hi", { schema: "triage" });
    expect(bodyOf(override).output_schema).toBe("triage");
  });

  it("returns the structured output rather than the whole envelope", async () => {
    const fetchMock = jsonFetch({ status: "completed", output: { answer: "yes" }, message: "yes" });
    const result = await createAgent<{ answer: string }>(identity, configWith(fetchMock)).ask("hi");
    expect(result).toEqual({ answer: "yes" });
  });

  it("exposes the whole envelope through run() for callers that need the ids", async () => {
    const fetchMock = jsonFetch({ status: "completed", output: null, conversation_id: "c_1" });
    const result = await createAgent(identity, configWith(fetchMock)).run("hi");
    expect(result.conversation_id).toBe("c_1");
  });

  it("resumes by conversation and thread, which is how the API addresses a pause", async () => {
    const fetchMock = jsonFetch({ status: "completed", output: {} });
    await createAgent(identity, configWith(fetchMock)).resume(
      { conversation: "c_1", thread: "t_1" },
      { approved: true }
    );
    const body = bodyOf(fetchMock);
    expect(urlOf(fetchMock)).toBe("https://api.test/v1/agent/resume");
    expect(body).toMatchObject({
      conversation_id: "c_1",
      thread_id: "t_1",
      resume_payload: { approved: true },
      product: "hiro-console",
    });
  });

  it("streams from the stream endpoint carrying the same id", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: done\r\ndata: {}\r\n\r\n"));
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(stream, { status: 200 }));
    const seen = [];
    for await (const event of createAgent(identity, configWith(fetchMock)).stream("hi")) {
      seen.push(event);
    }
    expect(urlOf(fetchMock)).toBe("https://api.test/v1/agent/stream");
    expect(bodyOf(fetchMock).agent_id).toBe(AGENT_ID);
    expect(seen).toHaveLength(1);
  });

  it("scopes table rows to this agent's id in the path", async () => {
    const fetchMock = jsonFetch({ id: "row_1" });
    await createAgent(identity, configWith(fetchMock)).tables.rows("tbl_9").insert({ subject: "x" });
    expect(urlOf(fetchMock)).toBe(`https://api.test/v1/agents/${AGENT_ID}/tables/tbl_9/rows`);
    expect(bodyOf(fetchMock)).toEqual({ data: { subject: "x" } });
  });

  it("writes memory as the batch of items the ingest endpoint takes", async () => {
    const fetchMock = jsonFetch({ items: [] });
    await createAgent(identity, configWith(fetchMock)).memory.add("she prefers email");
    expect(urlOf(fetchMock)).toBe(`https://api.test/v1/agents/${AGENT_ID}/memory`);
    expect(bodyOf(fetchMock)).toEqual({
      items: [{ content: "she prefers email", kind: "fact" }],
    });
  });

  it("searches memory over the query string the endpoint declares", async () => {
    const fetchMock = jsonFetch({ items: [] });
    await createAgent(identity, configWith(fetchMock)).memory.search("email");
    expect(urlOf(fetchMock)).toBe(
      `https://api.test/v1/agents/${AGENT_ID}/memory/search?q=email&limit=10`
    );
  });

  /**
   * I8: `user` is the caller's own id everywhere else, and the API's `principal_id`
   * is a row UUID — sending one as the other is a 422, or worse a write into whichever
   * partition that UUID happens to name.
   */
  it("names the end user on memory the way every other call does", async () => {
    const added = jsonFetch({ items: [] });
    await createAgent(identity, configWith(added)).memory.add("prefers email", { user: "cust_1" });
    expect(bodyOf(added)).toEqual({
      items: [{ content: "prefers email", kind: "fact", end_user: "cust_1" }],
    });

    const searched = jsonFetch({ items: [] });
    await createAgent(identity, configWith(searched)).memory.search("email", { user: "cust_1" });
    expect(new URL(urlOf(searched)).searchParams.get("end_user")).toBe("cust_1");
    expect(urlOf(searched)).not.toContain("principal_id");
  });

  /** I13: every one of these routes takes limit/offset; page 1 was the only reachable page. */
  it.each(["runs", "documents", "conversations", "rows"])(
    "asks for page two of %s",
    async (collection) => {
      const fetchMock = jsonFetch({});
      const agent = createAgent(identity, configWith(fetchMock));
      const page = { limit: 25, offset: 50 };
      const calls: Record<string, () => Promise<unknown>> = {
        runs: () => agent.runs.list(page),
        documents: () => agent.knowledge.list(page),
        conversations: () => agent.conversations.list(page),
        rows: () => agent.tables.rows("tbl_9").list(page),
      };
      await calls[collection]?.();
      expect(urlOf(fetchMock)).toContain("limit=25&offset=50");
    }
  );

  it("asks for only the page size the feedback route declares", async () => {
    const fetchMock = jsonFetch({});
    await createAgent(identity, configWith(fetchMock)).feedback.list({ limit: 3 });
    expect(urlOf(fetchMock)).toBe(`https://api.test/v1/agents/${AGENT_ID}/feedback?limit=3`);
  });

  it("leaves a collection unpaged when the caller asks for no page", async () => {
    const fetchMock = jsonFetch({});
    await createAgent(identity, configWith(fetchMock)).runs.list();
    expect(urlOf(fetchMock)).toBe(`https://api.test/v1/agents/${AGENT_ID}/runs`);
  });

  /** M17: an id reaches the path straight from caller code. */
  it("encodes an id rather than letting it address another route", async () => {
    const fetchMock = jsonFetch({});
    await createAgent(identity, configWith(fetchMock)).runs.get("../../../v1/agents");
    expect(urlOf(fetchMock)).toBe(
      `https://api.test/v1/agents/${AGENT_ID}/runs/..%2F..%2F..%2Fv1%2Fagents`
    );
  });

  it("encodes an id that would otherwise open a query string", async () => {
    const fetchMock = jsonFetch({});
    await createAgent(identity, configWith(fetchMock)).knowledge.get("doc?limit=999");
    expect(urlOf(fetchMock)).toBe(
      `https://api.test/v1/agents/${AGENT_ID}/documents/doc%3Flimit%3D999`
    );
  });

  /** I10: `InvokeResponse.output` is null for `needs_input` and `blocked`. */
  it("returns null from ask() when the run paused for input", async () => {
    const fetchMock = jsonFetch({ status: "needs_input", output: null, interrupt: { kind: "ask" } });
    const answer = await createAgent<{ answer: string }>(identity, configWith(fetchMock)).ask("hi");
    expect(answer).toBeNull();
  });

  /** M22: `schema: ""` is "no schema named", not "ask for the schema called empty string". */
  it("treats a blank schema as the agent's default", async () => {
    const fetchMock = jsonFetch({ output: {} });
    await createAgent(identity, configWith(fetchMock)).ask("hi", { schema: "" });
    expect(bodyOf(fetchMock).output_schema).toBe("reply");
  });

  it("returns the wand's content field", async () => {
    const fetchMock = jsonFetch({ content: "You are a helpful agent." });
    const value = await createAgent(identity, configWith(fetchMock)).fill(
      "system_prompt",
      "a support agent"
    );
    expect(urlOf(fetchMock)).toBe("https://api.test/v1/wand/generate");
    expect(bodyOf(fetchMock)).toMatchObject({
      generation_type: "system_prompt",
      prompt: "a support agent",
    });
    expect(value).toBe("You are a helpful agent.");
  });

  it("keeps identity readable without letting it reach the wire", () => {
    const fetchMock = jsonFetch({ output: {} });
    const agent = createAgent(identity, configWith(fetchMock));
    expect(agent.id).toBe(AGENT_ID);
    expect(agent.slug).toBe("support-bot");
    expect(agent.name).toBe("Support Agent");
  });
});

describe("an isolated agent", () => {
  it("refuses a run with no end user, before anything reaches the wire", async () => {
    const fetchMock = jsonFetch({ output: {} });
    const agent = createIsolatedAgent(identity, configWith(fetchMock));

    await expect(agent.ask("hi", {} as IsolatedRunOptions)).rejects.toBeInstanceOf(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the agent and what to do, so the message is actionable", async () => {
    const fetchMock = jsonFetch({ output: {} });
    const agent = createIsolatedAgent(identity, configWith(fetchMock));

    await expect(agent.ask("hi", {} as IsolatedRunOptions)).rejects.toThrow(/support-bot/);
    await expect(agent.ask("hi", {} as IsolatedRunOptions)).rejects.toThrow(/user/);
  });

  it("runs once the end user is named, by either option", async () => {
    const named = jsonFetch({ output: {} });
    await createIsolatedAgent(identity, configWith(named)).ask("hi", { user: "cust_1" });
    expect(bodyOf(named).principal).toEqual({ kind: "user", id: "cust_1" });

    const explicit = jsonFetch({ output: {} });
    await createIsolatedAgent(identity, configWith(explicit)).ask("hi", {
      user: "cust_1",
      principal: { kind: "lead", id: "cust_2" },
    });
    expect(bodyOf(explicit).principal).toEqual({ kind: "lead", id: "cust_2" });
  });

  it("guards run, stream and resume too, not just ask", () => {
    const fetchMock = jsonFetch({ output: {} });
    const agent = createIsolatedAgent(identity, configWith(fetchMock));
    const blank = {} as IsolatedRunOptions;

    expect(() => agent.run("hi", blank)).toThrow(IsolationError);
    expect(() => agent.stream("hi", blank)).toThrow(IsolationError);
    expect(() => agent.resume({ conversation: "c", thread: "t" }, "yes", blank)).toThrow(
      IsolationError
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leaves a shared agent alone", async () => {
    const fetchMock = jsonFetch({ output: {} });
    await createAgent(identity, configWith(fetchMock)).ask("hi");
    expect(fetchMock).toHaveBeenCalled();
  });

  /** M19: `" "` is truthy, so a blank end user used to satisfy the guard and 422 later. */
  it.each(["", "   ", "\t\n"])("refuses a whitespace end user (%j)", async (user) => {
    const fetchMock = jsonFetch({ output: {} });
    const agent = createIsolatedAgent(identity, configWith(fetchMock));

    await expect(agent.ask("hi", { user })).rejects.toBeInstanceOf(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a principal whose id is blank, not only a missing user", async () => {
    const fetchMock = jsonFetch({ output: {} });
    const agent = createIsolatedAgent(identity, configWith(fetchMock));

    await expect(
      agent.ask("hi", { user: "cust_1", principal: { kind: "user", id: "  " } })
    ).rejects.toBeInstanceOf(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never sends a blank principal id on a shared agent either", async () => {
    const fetchMock = jsonFetch({ output: {} });
    await createAgent(identity, configWith(fetchMock)).ask("hi", { user: "  " });
    expect(bodyOf(fetchMock).principal).toBeUndefined();
  });
});

/** 5b/5a: the knobs have to reach the typed methods, not only `client.raw`. */
describe("the transport knobs on a run", () => {
  function hangingFetch(): ReturnType<typeof vi.fn> {
    return vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason as Error);
          });
        })
    );
  }

  it("applies a per-call timeout to run()", async () => {
    const fetchMock = hangingFetch();
    const agent = createAgent(identity, { ...configWith(fetchMock), maxRetries: 0 });
    await expect(agent.run("hi", { timeoutMs: 5 })).rejects.toBeInstanceOf(TimeoutError);
  });

  it("cancels run() on the caller's signal", async () => {
    const fetchMock = hangingFetch();
    const agent = createAgent(identity, { ...configWith(fetchMock), maxRetries: 0 });
    const controller = new AbortController();
    const pending = agent.run("hi", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(AbortError);
  });

  it("keeps them off the request body, which the API would reject", async () => {
    const fetchMock = jsonFetch({ output: {} });
    await createAgent(identity, configWith(fetchMock)).ask("hi", { timeoutMs: 5_000 });
    expect(bodyOf(fetchMock).timeoutMs).toBeUndefined();
  });
});
