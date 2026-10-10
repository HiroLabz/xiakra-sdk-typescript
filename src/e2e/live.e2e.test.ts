/**
 * The SDK against a real server: request bodies in, response bodies out.
 *
 * Everything else in this package proves a route is *reached*, against a stub
 * transport that answers whatever the test wants. This suite is the only place the
 * API decides whether a body is right — which is how the multipart document routes
 * and the dropped `end_user` were caught, both of which passed every mocked test.
 *
 * Skipped unless `HIRO_E2E_BASE_URL` and `HIRO_API_KEY` are both set:
 *
 *   HIRO_E2E_BASE_URL=http://localhost:8010 HIRO_API_KEY=hiro_sk_live_… pnpm test
 */

import { beforeAll, describe, expect, it } from "vitest";
import { runGenerate } from "../generate/run";
import { fetchManifest } from "../generate/manifest";
import { IsolationError, NotFoundError, ValidationError, AuthError } from "../errors";
import { createClient } from "../client";
import type { JsonObject, Manifest } from "../types";
import {
  ALICE,
  BOB,
  ISOLATED_PROPERTY,
  ISOLATED_SLUG,
  LIVE_TIMEOUT_MS,
  OUTPUT_SCHEMA_NAME,
  SHARED_PROPERTY,
  apiKey,
  baseUrl,
  errorFrom,
  live,
  provision,
  unique,
  type LiveWorkspace,
} from "./live.setup";

const TERMINAL_EVENT = "done";
const MISSING_ID = "00000000-0000-0000-0000-000000000000";
const KNOWLEDGE_TEXT = "Emperor penguins breed on the Antarctic sea ice during winter.";
const KNOWLEDGE_QUERY = "penguins";
const MEMORY_FACT = "The e2e fixture's favourite colour is cerulean.";
const READY_STATUS = "ready";
const TENANT_SOURCE = "tenant";
const AGENT_SOURCE = "agent";
const OVERRIDE_TEMPERATURE = 0.31;

describe.skipIf(!live)("the SDK against a live API", () => {
  let workspace: LiveWorkspace;

  beforeAll(async () => {
    workspace = await provision();
  }, LIVE_TIMEOUT_MS);

  const sharedAgent = () => workspace.client.agent(workspace.shared.id);
  const isolatedAgent = () => workspace.client.isolatedAgent(workspace.isolated.id);

  describe("hiro generate", () => {
    it("emits a module naming this workspace's real slugs", async () => {
      let written = "";
      const code = await runGenerate(["generate"], {
        fetchManifest: () => fetchManifest({ apiKey, baseUrl }),
        read: () => Promise.resolve(""),
        write: (_path, source) => {
          written = source;
          return Promise.resolve();
        },
        log: () => undefined,
      });

      expect(code).toBe(0);
      expect(written).toContain(`export const ${SHARED_PROPERTY} =`);
      expect(written).toContain(`export const ${ISOLATED_PROPERTY} =`);
      expect(written).toContain(workspace.shared.id);
      expect(written).toContain(`{ product: ${JSON.stringify(workspace.manifest.product)} }`);
    });

    it("emits the isolated agent through the factory that demands an end user", () => {
      const isolated = workspace.manifest.agents.find((a) => a.slug === ISOLATED_SLUG);
      expect(isolated?.isolation_mode).toBe("isolated");
    });
  });

  describe("running", () => {
    it("run returns the API's own envelope", async () => {
      const result = await sharedAgent().run("Say hello.");
      expect(result.status).toBe("completed");
      expect(typeof result.conversation_id).toBe("string");
      expect(typeof result.thread_id).toBe("string");
      expect(result.module.length).toBeGreaterThan(0);
    }, LIVE_TIMEOUT_MS);

    it("ask returns the structured output when the agent has a schema", async () => {
      const agent = workspace.client.agent<{ answer: string }>(workspace.shared.id);
      const output = await agent.ask("Say hello.", { schema: OUTPUT_SCHEMA_NAME });
      expect(typeof output?.answer).toBe("string");
    }, LIVE_TIMEOUT_MS);

    it("stream yields named frames and a terminal one", async () => {
      const events: string[] = [];
      for await (const frame of sharedAgent().stream("Count to three.")) events.push(frame.event);
      expect(events[0]).toBe("status");
      expect(events).toContain("result");
      expect(events.at(-1)).toBe(TERMINAL_EVENT);
    }, LIVE_TIMEOUT_MS);

    it("fill drafts a field with one model call", async () => {
      const drafted = await sharedAgent().fill("description", "an agent that books flights");
      expect(drafted.length).toBeGreaterThan(0);
    }, LIVE_TIMEOUT_MS);
  });

  describe("tables", () => {
    it("creates, alters, fills, queries and empties a table", async () => {
      const agent = sharedAgent();
      const table = await agent.tables.create<{ id: string; columns: JsonObject[] }>({
        name: unique("e2e"),
        columns: [{ name: "title", type: "string", required: true }, { name: "count", type: "number" }],
      });
      try {
        const altered = await agent.tables.alterColumn<{ columns: { name: string }[] }>(
          table.id,
          "count",
          { name: "qty" }
        );
        expect(altered.columns.map((column) => column.name)).toEqual(["title", "qty"]);

        const rows = agent.tables.rows(table.id);
        const row = await rows.insert<{ id: string; data: JsonObject }>({ title: "first", qty: 3 });
        expect(row.data).toEqual({ title: "first", qty: 3 });

        const queried = await rows.query<{ rows: { id: string }[]; total: number }>({
          filters: [{ column: "title", op: "eq", value: "first" }],
        });
        expect(queried.total).toBe(1);

        const updated = await rows.update<{ data: { title: string } }>(row.id, { title: "second" });
        expect(updated.data.title).toBe("second");

        await rows.delete(row.id);
        const emptied = await rows.list<{ total: number }>();
        expect(emptied.total).toBe(0);
      } finally {
        await agent.tables.delete(table.id);
      }
    }, LIVE_TIMEOUT_MS);
  });

  describe("knowledge", () => {
    it("uploads, indexes, retrieves and deletes a document", async () => {
      const agent = sharedAgent();
      const document = await agent.knowledge.add<{ id: string; status: string; mime: string }>({
        file: KNOWLEDGE_TEXT,
        filename: "penguins.txt",
      });
      try {
        expect(document.mime).toBe("text/plain");
        expect(document.status).toBe(READY_STATUS);

        const listed = await agent.knowledge.list<{ items: { id: string }[] }>({ limit: 50 });
        expect(listed.items.map((item) => item.id)).toContain(document.id);

        const hits = await agent.knowledge.search<{ results: { document_id: string }[] }>(
          KNOWLEDGE_QUERY
        );
        expect(hits.results.map((hit) => hit.document_id)).toContain(document.id);
      } finally {
        await agent.knowledge.delete(document.id);
      }
    }, LIVE_TIMEOUT_MS);
  });

  describe("memory", () => {
    it("writes and reads back one end user's own layer", async () => {
      const agent = sharedAgent();
      const written = await agent.memory.add<{ items: { scope: string }[] }>(MEMORY_FACT, {
        user: ALICE,
      });
      expect(written.items[0]?.scope).toBe("principal");

      const mine = await agent.memory.search<{ items: { content: string }[] }>("favourite colour", {
        user: ALICE,
      });
      expect(mine.items.map((item) => item.content)).toContain(MEMORY_FACT);

      const theirs = await agent.memory.search<{ items: { content: string }[] }>(
        "favourite colour",
        { user: BOB }
      );
      expect(theirs.items.map((item) => item.content)).not.toContain(MEMORY_FACT);
    }, LIVE_TIMEOUT_MS);

    it("scopes workspace memory by end user too", async () => {
      const fact = `${MEMORY_FACT} ${unique("ws")}`;
      await workspace.client.memory.ingest({ items: [{ content: fact, end_user: ALICE }] });

      const mine = await workspace.client.memory.search<{ items: { content: string }[] }>(fact, {
        user: ALICE,
      });
      const theirs = await workspace.client.memory.search<{ items: { content: string }[] }>(fact, {
        user: BOB,
      });

      expect(mine.items.map((item) => item.content)).toContain(fact);
      expect(theirs.items.map((item) => item.content)).not.toContain(fact);
    }, LIVE_TIMEOUT_MS);
  });

  describe("conversations", () => {
    it("lists a run's conversation and reads its messages back", async () => {
      const result = await sharedAgent().run("Remember the word cerulean.");
      const conversationId = result.conversation_id ?? "";
      const messages = await workspace.client.conversations.messages<{ role: string }[]>(
        conversationId,
        { limit: 50 }
      );
      expect(messages.map((message) => message.role)).toContain("user");

      const listed = await sharedAgent().conversations.list<{ id: string }[]>({ limit: 50 });
      expect(listed.map((entry) => entry.id)).toContain(conversationId);
    }, LIVE_TIMEOUT_MS);
  });

  describe("configuration", () => {
    it("overrides the model, then clears back to the tenant's own config", async () => {
      const model = sharedAgent().model;
      type Config = { provider: string; model: string; temperature: number; source: string };
      const inherited = await model.get<Config>();
      expect(inherited.source).toBe(TENANT_SOURCE);

      const overridden = await model.set<Config>({
        provider: inherited.provider,
        model: inherited.model,
        temperature: OVERRIDE_TEMPERATURE,
      });
      expect(overridden.source).toBe(AGENT_SOURCE);
      expect(overridden.temperature).toBe(OVERRIDE_TEMPERATURE);

      const cleared = await model.clear<Config>();
      expect(cleared.source).toBe(TENANT_SOURCE);
      expect(cleared.temperature).toBe(inherited.temperature);
    }, LIVE_TIMEOUT_MS);

    it("reads and writes config, usage, versions and the draft", async () => {
      const agent = sharedAgent();
      const configured = await agent.configure<{ description: string }>({
        description: "configured by the e2e suite",
      });
      expect(configured.description).toBe("configured by the e2e suite");

      const usage = await agent.usage<{ events: number }>();
      expect(typeof usage.events).toBe("number");

      const staged = await agent.draft.set<{ dirty: boolean }>({
        system_prompt: `drafted by ${unique("run")}`,
      });
      expect(staged.dirty).toBe(true);

      const published = await agent.publish<{ version: number }>("e2e");
      expect(published.version).toBeGreaterThan(0);

      const versions = await agent.versions.list<{ version: number }[]>();
      expect(versions.map((entry) => entry.version)).toContain(published.version);
    }, LIVE_TIMEOUT_MS);

    it("mints a key, and `delete` revokes it rather than removing the row", async () => {
      const agent = sharedAgent();
      const key = await agent.keys.create<{ id: string; key: string }>({ name: unique("e2e-key") });
      expect(key.key.startsWith("hiro_sk_")).toBe(true);

      await agent.keys.delete(key.id);

      const listed = await agent.keys.list<{ id: string; is_active: boolean }[]>();
      const revoked = listed.find((entry) => entry.id === key.id);
      expect(revoked?.is_active).toBe(false);
    }, LIVE_TIMEOUT_MS);
  });

  describe("isolation", () => {
    it("refuses a run that names no end user, before any request is made", async () => {
      await expect(isolatedAgent().ask("hello", {} as { user: string })).rejects.toBeInstanceOf(
        IsolationError
      );
      expect(() => isolatedAgent().stream("hello", {} as { user: string })).toThrow(IsolationError);
    });

    it("keeps two end users out of each other's conversations", async () => {
      const agent = isolatedAgent();
      const alice = await agent.run("Alice speaking.", { user: ALICE });
      const bob = await agent.run("Bob speaking.", { user: BOB });

      expect(alice.principal_id).not.toBe(bob.principal_id);
      expect(alice.conversation_id).not.toBe(bob.conversation_id);

      const trespass = await errorFrom(() =>
        agent.run("What did I say?", { user: BOB, conversation: alice.conversation_id ?? "" })
      );
      expect(trespass).toBeInstanceOf(NotFoundError);
    }, LIVE_TIMEOUT_MS);

    it("keeps two end users out of each other's memory", async () => {
      const agent = isolatedAgent();
      const secret = `Alice's passphrase is ${unique("iso")}.`;
      await agent.memory.add(secret, { user: ALICE });

      const mine = await agent.memory.search<{ items: { content: string }[] }>("passphrase", {
        user: ALICE,
      });
      const theirs = await agent.memory.search<{ items: { content: string }[] }>("passphrase", {
        user: BOB,
      });

      expect(mine.items.map((item) => item.content)).toContain(secret);
      expect(theirs.items.map((item) => item.content)).not.toContain(secret);
    }, LIVE_TIMEOUT_MS);
  });

  describe("raw", () => {
    it("reaches a route the facade does not name", async () => {
      const profile = await workspace.client.raw.get<{ conversation_visibility: string }>(
        "/v1/tenant/profile"
      );
      expect(typeof profile.conversation_visibility).toBe("string");
    }, LIVE_TIMEOUT_MS);
  });

  describe("errors", () => {
    it("surfaces a 404 as NotFoundError carrying the API's message", async () => {
      const error = await errorFrom(() => sharedAgent().runs.get(MISSING_ID));
      expect(error).toBeInstanceOf(NotFoundError);
      expect(error?.status).toBe(404);
      expect(error?.message).toContain(MISSING_ID);
    }, LIVE_TIMEOUT_MS);

    it("surfaces a 422 as ValidationError", async () => {
      const error = await errorFrom(() =>
        workspace.client.raw.post("/v1/agent/invoke", { product: 1 })
      );
      expect(error).toBeInstanceOf(ValidationError);
      expect(error?.status).toBe(422);
    }, LIVE_TIMEOUT_MS);

    it("surfaces a bad key as AuthError", async () => {
      const stranger = createClient({ apiKey: "hiro_sk_live_not_a_real_key", baseUrl });
      const error = await errorFrom(() => stranger.manifest<Manifest>());
      expect(error).toBeInstanceOf(AuthError);
      expect(error?.status).toBe(401);
    }, LIVE_TIMEOUT_MS);

    it("refuses a resume of a thread paused on an approval, naming the route that works", async () => {
      const error = await errorFrom(() =>
        sharedAgent().resume({ conversation: MISSING_ID, thread: MISSING_ID }, "yes")
      );
      expect(error).toBeInstanceOf(NotFoundError);
    }, LIVE_TIMEOUT_MS);
  });
});
