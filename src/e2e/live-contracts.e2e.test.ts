/**
 * The three contracts the SDK gained, plus the call that shipped broken without them.
 *
 * Everything here is deliberately live. `closeThread` posted no body for a whole release
 * because every test in this package stubs `fetch`, and a stub answers 200 to a body the
 * API would have refused; the agent selector is a *header*, which a body-reading test
 * cannot see at all; and an approval token only exists while a real run is really paused.
 * So each of these fails against a stub and only passes against a server.
 *
 * Skipped unless `HIRO_E2E_BASE_URL` and `HIRO_API_KEY` are both set.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentHandle, RunOptions } from "../agent";
import { HiroError, ValidationError } from "../errors";
import type { Interrupt, JsonObject, RunResult } from "../types";
import {
  LIVE_TIMEOUT_MS,
  OUTPUT_SCHEMA_NAME,
  errorFrom,
  live,
  provision,
  unique,
  type LiveWorkspace,
} from "./live.setup";

const GATED_TOOL = "memory_add";
const GATE_PROMPT =
  "You always use the memory_add tool to save anything the user asks you to remember.";
const APPROVAL_KIND = "tool_approval";

const CLOSED = "closed";
const NEEDS_INPUT = "needs_input";
const PENDING = "pending";

const INVOICE = "Invoice total: 42 dollars. Customer: Acme.";
const REMEMBER = "Remember that my favourite colour is cerulean.";

type GatedConfig = {
  enabled_tools: string[];
  approval_required_tools: string[];
  system_prompt: string;
};

type Thread = { id: string; status: string; closed_at: string | null };
type Conversation = { id: string; status: string };
type Usage = { events: number };
type Extraction = { schema_name: string; output: JsonObject };
type Pending = { status: string; tool: string | null };

describe.skipIf(!live)("the contracts the SDK speaks to a live API", () => {
  let workspace: LiveWorkspace;

  beforeAll(async () => {
    workspace = await provision();
  }, LIVE_TIMEOUT_MS);

  const sharedAgent = (): AgentHandle => workspace.client.agent(workspace.shared.id);

  it(
    "closes the thread a run opened, body and all",
    async () => {
      const result = await sharedAgent().run("Say hello.");
      const closed = await workspace.client.conversations.closeThread<Thread>(
        result.conversation_id ?? "",
        result.thread_id ?? "",
        { transcript: "user: hello" }
      );

      expect(closed.id).toBe(result.thread_id);
      expect(closed.status).toBe(CLOSED);
      expect(closed.closed_at).not.toBeNull();
    },
    LIVE_TIMEOUT_MS
  );

  describe("the agent a charged call is billed to", () => {
    it(
      "bills fill to the handle's agent, not the key's",
      async () => {
        const agent = sharedAgent();
        const before = await agent.usage<Usage>();

        expect((await agent.fill("description", "an agent that books flights")).length)
          .toBeGreaterThan(0);

        expect((await agent.usage<Usage>()).events).toBeGreaterThan(before.events);
      },
      LIVE_TIMEOUT_MS
    );

    /**
     * The proof that it is the handle, not the key, choosing the agent.
     *
     * The tenant key is bound to no agent, so the workspace-level twin of this call falls
     * back to the tenant default — which has never heard of this schema. One route, one
     * key, two answers, and the only difference is the agent the handle names.
     */
    it(
      "reads the schema registry of the handle's own agent when extracting",
      async () => {
        const extracted = await sharedAgent().knowledge.extract<Extraction>({
          file: INVOICE,
          schema: OUTPUT_SCHEMA_NAME,
          filename: "invoice.txt",
        });
        expect(extracted.schema_name).toBe(OUTPUT_SCHEMA_NAME);

        const unattributed = await errorFrom(() =>
          workspace.client.documents.extract({
            file: INVOICE,
            schema: OUTPUT_SCHEMA_NAME,
            filename: "invoice.txt",
          })
        );
        expect(unattributed).toBeInstanceOf(HiroError);
        expect(unattributed?.message).toContain(OUTPUT_SCHEMA_NAME);
      },
      LIVE_TIMEOUT_MS
    );
  });

  describe("which conversation a turn joins", () => {
    it(
      "replaces the conversation the turn would have rejoined, keeping its history",
      async () => {
        const agent = sharedAgent();
        const user = unique("newconv");

        const first = await agent.run("First turn.", { user });
        const second = await agent.run("Fresh start.", { user, newConversation: true });
        expect(second.conversation_id).not.toBe(first.conversation_id);

        const replaced = await workspace.client.conversations.get<Conversation>(
          first.conversation_id ?? ""
        );
        expect(replaced.status).toBe(CLOSED);
      },
      LIVE_TIMEOUT_MS
    );

    it(
      "gives two sessions of one end user two conversations",
      async () => {
        const agent = sharedAgent();
        const user = unique("session");

        const one = await agent.run("Tab one.", { user, session: unique("tab") });
        const two = await agent.run("Tab two.", { user, session: unique("tab") });

        expect(one.conversation_id).not.toBe(two.conversation_id);
      },
      LIVE_TIMEOUT_MS
    );

    it(
      "refuses a turn that names a conversation and asks for a new one",
      async () => {
        const conflicting = {
          conversation: unique("cnv"),
          newConversation: true,
        } as unknown as RunOptions;

        const refused = await errorFrom(() => sharedAgent().run("Which is it?", conflicting));

        expect(refused).toBeInstanceOf(ValidationError);
      },
      LIVE_TIMEOUT_MS
    );
  });

  /**
   * The shared agent, temporarily gating one tool it reliably reaches for.
   *
   * Reconfigured in place rather than provisioned as a third agent: the workspace sits at
   * its plan's agent cap, where one more is a 409 rather than a slow test.
   */
  describe("an approval pause", () => {
    let before: GatedConfig;

    beforeAll(async () => {
      before = await sharedAgent().config<GatedConfig>();
      await sharedAgent().configure({
        enabled_tools: [GATED_TOOL],
        approval_required_tools: [GATED_TOOL],
        system_prompt: GATE_PROMPT,
      });
    }, LIVE_TIMEOUT_MS);

    afterAll(async () => {
      await sharedAgent().configure({
        enabled_tools: before.enabled_tools,
        approval_required_tools: before.approval_required_tools,
        system_prompt: before.system_prompt,
      });
    }, LIVE_TIMEOUT_MS);

    it(
      "carries the token the approvals route takes, beside the URL it used to hide in",
      async () => {
        const paused: RunResult = await sharedAgent().run(REMEMBER, { user: unique("approval") });
        expect(paused.status).toBe(NEEDS_INPUT);

        const interrupt = paused.interrupt as Interrupt;
        expect(interrupt.kind).toBe(APPROVAL_KIND);
        const token = interrupt.token ?? "";
        expect(token.length).toBeGreaterThan(0);
        expect(interrupt.approval_url ?? "").toContain(token);

        const pending = await workspace.client.approvals.get<Pending>(token);
        expect(pending.status).toBe(PENDING);
        expect(pending.tool).toBe(GATED_TOOL);
      },
      LIVE_TIMEOUT_MS
    );
  });
});
