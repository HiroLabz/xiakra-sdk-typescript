import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentIdentity, IsolatedRunOptions } from "./agent";
import { MissingBaseUrlError } from "./base-url";
import { createClient, resolveConfig } from "./client";
import { AgentIdError, IsolationError, ValidationError } from "./errors";
import type { JsonObject, NiruSyncResult } from "./types";

const AGENT_ID = "3f1a6c22-0000-4000-8000-000000000001";

beforeEach(() => {
  vi.stubEnv("HIRO_API_BASE", "https://api.test");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("resolveConfig", () => {
  it("refuses a secret key when a document exists", () => {
    vi.stubGlobal("document", {});
    expect(() => resolveConfig({ apiKey: "hiro_sk_live_abc" })).toThrow(/browser/i);
  });

  it("refuses a test secret key in the browser too", () => {
    vi.stubGlobal("document", {});
    expect(() => resolveConfig({ apiKey: "hiro_test_abc" })).toThrow(/browser/i);
  });

  it("allows a publishable key in the browser", () => {
    vi.stubGlobal("document", {});
    expect(() => resolveConfig({ apiKey: "hiro_pk_live_abc" })).not.toThrow();
  });

  it("allows a secret key on the server", () => {
    expect(() => resolveConfig({ apiKey: "hiro_sk_live_abc" })).not.toThrow();
  });

  it("names the environment variable when no key is present", () => {
    vi.stubEnv("HIRO_API_KEY", "");
    expect(() => resolveConfig({})).toThrow(/HIRO_API_KEY/);
  });

  /**
   * 5f: on Cloudflare Workers without `nodejs_compat` there is no `process` at all,
   * and an unguarded `process.env` is a `ReferenceError` before the client even exists.
   */
  it("constructs where `process` does not exist", () => {
    vi.stubGlobal("process", undefined);
    expect(() =>
      createClient({ apiKey: "hiro_pk_live_abc", baseUrl: "https://api.test" })
    ).not.toThrow();
  });

  it("falls back to its product default where there is no environment to read", () => {
    vi.stubGlobal("process", undefined);
    const config = resolveConfig({ apiKey: "hiro_pk_live_abc", baseUrl: "https://api.test" });
    expect(config.product).toBe("hiro-console");
  });

  it.each([undefined, "", "   "])(
    "refuses an unset host (%j) before any request is made",
    (unset) => {
      vi.stubEnv("HIRO_API_BASE", unset ?? "");
      const fetchMock = vi.fn();
      expect(() => createClient({ apiKey: "hiro_sk_secret", fetch: fetchMock })).toThrow(
        MissingBaseUrlError
      );
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );
});

describe("workspace agents", () => {
  it("updates one agent, such as activating it after its first publish", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const client = createClient({ apiKey: "hiro_sk_test", baseUrl: "https://api.test", fetch: fetchMock });
    await client.agents.update("3f1a6c22-0000-4000-8000-000000000001", { status: "active" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("https://api.test/v1/agents/3f1a6c22-0000-4000-8000-000000000001");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ status: "active" });
  });
});

describe("workspace agent spec authoring", () => {
  it("validates and imports spec documents", async () => {
    const fetchMock = vi.fn().mockImplementation(
      () => Promise.resolve(new Response("{}", { status: 200 }))
    );
    const client = createClient({
      apiKey: "hiro_sk_test",
      baseUrl: "https://api.test",
      fetch: fetchMock,
    });
    await client.agentSpecs.validate("kind: Agent");
    await client.agentSpecs.importSpec("kind: Agent", { includeSampleDocuments: false });
    await client.agentSpecs.schema();
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "https://api.test/v1/agent-specs/validate",
      "https://api.test/v1/agent-specs/import",
      "https://api.test/v1/agent-specs/schema",
    ]);
    const init = fetchMock.mock.calls[1]?.[1] as RequestInit | undefined;
    const imported = JSON.parse(init?.body as string) as unknown;
    expect(imported).toEqual({
      document: "kind: Agent",
      format: null,
      include_sample_documents: false,
    });
  });
});

describe("addressing an agent by something that is not an id", () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
  const client = () => createClient({ apiKey: "hiro_sk_test", fetch: fetchMock });

  it.each(["agent", "isolatedAgent"] as const)(
    "refuses a slug at the line that named it, from %s",
    (accessor) => {
      fetchMock.mockClear();

      expect(() => client()[accessor]("support-bot")).toThrow(AgentIdError);
      try {
        client()[accessor]("support-bot");
      } catch (error) {
        const { message } = error as AgentIdError;
        expect(message).toContain('"support-bot" is not an agent id');
        expect(message).toContain("UUID");
        expect(message).toContain("client.manifest()");
        expect(message).toContain("hiro generate");
      }
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("is the same validation error the API would have answered with", () => {
    try {
      client().agent("support-bot");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).status).toBe(422);
      expect((error as ValidationError).code).toBe("bad_request");
    }
  });

  it("accepts an id in either case, as the API's own parser does", () => {
    expect(() => client().agent(AGENT_ID.toUpperCase())).not.toThrow();
  });
});

/**
 * M19: a bare id carries no isolation mode, so `agent(id)` cannot demand an end user
 * and its runtime guard never fires. Naming the mode is what restores the guarantee.
 */
describe("a runtime handle for an isolated agent", () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
  const client = () => createClient({ apiKey: "hiro_sk_test", fetch: fetchMock });

  it("refuses a run that names no end user", async () => {
    fetchMock.mockClear();
    const agent = client().isolatedAgent(AGENT_ID);

    await expect(agent.ask("hi", { user: "" })).rejects.toBeInstanceOf(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("runs once the end user is named", async () => {
    fetchMock.mockClear();
    await client().isolatedAgent(AGENT_ID).ask("hi", { user: "cust_1" });
    expect(fetchMock).toHaveBeenCalled();
  });

  it("keeps the plain accessor unguarded, as an agent of unknown mode must be", async () => {
    fetchMock.mockClear();
    await client().agent(AGENT_ID).ask("hi");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("isolates a generated identity too, without mutating the caller's copy", async () => {
    fetchMock.mockClear();
    const shared: AgentIdentity = { id: AGENT_ID, slug: "support-bot", name: "Support Agent" };

    const agent = client().isolatedAgent(shared);

    await expect(
      agent.ask("hi", {} as IsolatedRunOptions)
    ).rejects.toBeInstanceOf(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(shared.isolated).toBeUndefined();
  });

  it("never widens an identity the generator already isolated", async () => {
    fetchMock.mockClear();
    const isolated: AgentIdentity = { id: AGENT_ID, slug: "vault", name: "Vault", isolated: true };

    await expect(client().agent(isolated).ask("hi")).rejects.toBeInstanceOf(IsolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("closing a thread", () => {
  const recorder = () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
    const client = createClient({
      apiKey: "k",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    return { client, fetchMock };
  };
  const sentBody = (fetchMock: ReturnType<typeof vi.fn>): string | undefined =>
    (fetchMock.mock.calls[0]?.[1] as { body?: string }).body;

  /** The route declares a request model, so a body-less POST is a 422, not a close. */
  it("always sends a body the route can parse", async () => {
    const { client, fetchMock } = recorder();

    await client.conversations.closeThread("cnv_1", "thr_1");

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api.test/v1/conversations/cnv_1/threads/thr_1/close"
    );
    expect(sentBody(fetchMock)).toBe("{}");
  });

  it("carries the transcript that feeds the principal's memory", async () => {
    const { client, fetchMock } = recorder();

    await client.conversations.closeThread("cnv_1", "thr_1", { transcript: "user: hi" });

    expect(JSON.parse(sentBody(fetchMock) ?? "")).toEqual({ transcript: "user: hi" });
  });
});

describe("workspace memory", () => {
  it("names the end user as `end_user`, the only id the API resolves from an SDK", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const client = createClient({
      apiKey: "k",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    await client.memory.search("locker code", { user: "alice" });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.pathname).toBe("/v1/memory/search");
    expect(url.searchParams.get("end_user")).toBe("alice");
    expect(url.searchParams.get("q")).toBe("locker code");
  });

  it("sends no end_user at all when none is named, rather than an empty one", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const client = createClient({
      apiKey: "k",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    await client.memory.search("locker code");

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.has("end_user")).toBe(false);
  });
});

describe("skill lifecycle", () => {
  const recorder = () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
    const client = createClient({
      apiKey: "k",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    return { client, fetchMock };
  };

  it("sends creator conversations as structured messages", async () => {
    const { client, fetchMock } = recorder();
    await client.skills.generate([{ role: "user", content: "Teach refund triage" }]);

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api.test/v1/skills/creator/generate"
    );
    expect(JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string)).toEqual({
      messages: [{ role: "user", content: "Teach refund triage" }],
    });
  });

  it("binds test and publish calls to the saved skill", async () => {
    const { client, fetchMock } = recorder();
    await client.skills.test("skill-1", "Refund order 42", "Return a reason");
    await client.skills.publish("skill-1", "proof-1");

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api.test/v1/skills/skill-1/test"
    );
    expect(JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string)).toEqual({
      test_attestation: "proof-1",
    });
  });
});

describe("niru sync", () => {
  it("posts to /v1/skills/niru-sync with no body and returns the typed result", async () => {
    const result = { synced: 3, removed: 1, refused: [{ id: "s1", name: "bad", reason: "Fails the scan." }], pending: 0 };
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(result), { status: 200 })));
    const client = createClient({
      apiKey: "k",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    const synced: NiruSyncResult = await client.skills.niruSync();

    expect(synced).toEqual(result);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.test/v1/skills/niru-sync");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
  });
});

describe("capability vocabularies", () => {
  const recorder = (payload = "{}") => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response(payload, { status: 200 })));
    const client = createClient({
      apiKey: "k",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    return { client, fetchMock };
  };
  const bodyOf = (fetchMock: ReturnType<typeof vi.fn>, index: number): JsonObject =>
    JSON.parse((fetchMock.mock.calls[index]?.[1] as RequestInit).body as string) as JsonObject;

  /** MODULE keys and TOOL keys are different namespaces; one route cannot serve both. */
  it("reads the two catalogs from separate routes", async () => {
    const { client, fetchMock } = recorder();
    await client.catalog.modules();
    await client.catalog.tools();

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.test/v1/tenant/modules");
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://api.test/v1/tenant/tools");
  });

  /** An omitted `tools` must not reach the wire as `[]`, which means EVERY tool. */
  it("never sends the capability list the caller left alone", async () => {
    const { client, fetchMock } = recorder();
    const agent = client.agent(AGENT_ID);

    await agent.capabilities.set({ modules: ["summarize"] });
    await agent.capabilities.set({ tools: ["web_search"] });
    await agent.capabilities.set({ modules: ["summarize"], tools: [] });

    expect(bodyOf(fetchMock, 0)).toEqual({ enabled_modules: ["summarize"] });
    expect(bodyOf(fetchMock, 1)).toEqual({ enabled_tools: ["web_search"] });
    expect(bodyOf(fetchMock, 2)).toEqual({
      enabled_modules: ["summarize"],
      enabled_tools: [],
    });
  });

  it("reads both lists back and defaults a null to empty", async () => {
    const { client } = recorder(
      JSON.stringify({ enabled_modules: ["summarize"], enabled_tools: null })
    );

    expect(await client.agent(AGENT_ID).capabilities.get()).toEqual({
      modules: ["summarize"],
      tools: [],
    });
  });

  /** Publish only accepts an attestation minted by a passing test, so a skill that
   * depends on conversation context must be able to state it. */
  it("sends skill test context only when it is given", async () => {
    const { client, fetchMock } = recorder();
    await client.skills.test("skill-1", "Refund order 42", undefined, { plan: "enterprise" });
    await client.skills.test("skill-1", "Refund order 42");

    expect(bodyOf(fetchMock, 0)).toEqual({
      test_input: "Refund order 42",
      context: { plan: "enterprise" },
    });
    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("context");
  });
});
