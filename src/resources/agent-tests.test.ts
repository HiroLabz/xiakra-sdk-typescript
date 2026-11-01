/** `agent.agentTests`: every agent test route, over a recording fetch. */

import { describe, expect, it, vi } from "vitest";

import { createClient } from "../client";
import type { AgentTestExternalRun } from "../agent-test-types";

const AGENT = "00000000-0000-4000-8000-000000000001";
const BASE = "https://api.test";
const TESTS = `/v1/agents/${AGENT}/agent-tests`;
const RUNS = `/v1/agents/${AGENT}/agent-test-runs`;
const SOURCE = "test: Greets\nsteps:\n  - say: Hi\n";

function setup(bodies: string[] = []) {
  const calls: [string, string, unknown][] = [];
  const fetchMock = vi.fn((url: string | URL, init?: RequestInit) => {
    calls.push([
      init?.method ?? "GET",
      String(url).replace(BASE, ""),
      typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    ]);
    return Promise.resolve(new Response(bodies.shift() ?? "{}", { status: 200 }));
  });
  const client = createClient({
    apiKey: "hiro_sk_test",
    baseUrl: BASE,
    fetch: fetchMock as unknown as typeof globalThis.fetch,
  });
  return { tests: client.agent(AGENT).agentTests, calls };
}

describe("agent tests", () => {
  it("saves, reads and deletes tests by their YAML source", async () => {
    const { tests, calls } = setup();
    await tests.list();
    await tests.validate(SOURCE);
    await tests.create(SOURCE);
    await tests.get("t1");
    await tests.update("t1", SOURCE);
    await tests.delete("t1");

    expect(calls).toEqual([
      ["GET", TESTS, undefined],
      ["POST", `${TESTS}:validate`, { source: SOURCE }],
      ["POST", TESTS, { source: SOURCE }],
      ["GET", `${TESTS}/t1`, undefined],
      ["PUT", `${TESTS}/t1`, { source: SOURCE }],
      ["DELETE", `${TESTS}/t1`, undefined],
    ]);
  });

  it("starts hosted runs and reads them back", async () => {
    const { tests, calls } = setup();
    await tests.run("t1");
    await tests.run("t1", { trials: 1 });
    await tests.runAll();
    await tests.runAll({ tag: "smoke" });
    await tests.runs("t1");
    await tests.runs("t1", { limit: 3 });
    await tests.getRun("r1");

    expect(calls).toEqual([
      ["POST", `${TESTS}/t1/runs`, undefined],
      ["POST", `${TESTS}/t1/runs`, { trials: 1 }],
      ["POST", `${TESTS}:run-all`, { tag: null }],
      ["POST", `${TESTS}:run-all`, { tag: "smoke" }],
      ["GET", `${TESTS}/t1/runs`, undefined],
      ["GET", `${TESTS}/t1/runs?limit=3`, undefined],
      ["GET", `${RUNS}/r1`, undefined],
    ]);
  });

  it("drives an external run turn by turn until next is null", async () => {
    const run = { id: "r1", test_id: "t1", status: "running" };
    const next = {
      trial: 1,
      attempt: 0,
      chat: 0,
      turn: 0,
      message: "Hi",
      messages: [{ role: "user", content: "Hi" }],
      conversation_id: "c1",
    };
    const { tests, calls } = setup([
      JSON.stringify({ run, next }),
      JSON.stringify({ run: { ...run, status: "pass" }, next: null }),
    ]);

    let step: AgentTestExternalRun = await tests.startExternalRun("t1");
    while (step.next) {
      const turn = step.next;
      step = await tests.answerTurn(step.run.id, {
        trial: turn.trial,
        attempt: turn.attempt,
        turn: turn.turn,
        reply: "Hello! How can I help?",
        tool_calls: null,
      });
    }

    expect(step.run.status).toBe("pass");
    expect(calls).toEqual([
      ["POST", `${TESTS}/t1/runs:external`, undefined],
      [
        "POST",
        `${RUNS}/r1/turns`,
        { trial: 1, attempt: 0, turn: 0, reply: "Hello! How can I help?", tool_calls: null },
      ],
    ]);
  });

  it("drafts, checks publishing, lists tools and handles the AI reviewer", async () => {
    const { tests, calls } = setup();
    await tests.draft({ from: "describe", text: "Books a table" });
    await tests.draft({ from: "conversation", conversation_id: "c1" });
    await tests.draft({ from: "suggest" });
    await tests.publishCheck();
    await tests.tools();
    await tests.reviewer();
    await tests.overrule("r1", { trial: 1, check: 2, right: true });

    expect(calls).toEqual([
      ["POST", `${TESTS}:draft`, { from: "describe", text: "Books a table" }],
      ["POST", `${TESTS}:draft`, { from: "conversation", conversation_id: "c1" }],
      ["POST", `${TESTS}:draft`, { from: "suggest" }],
      ["GET", `${TESTS}:publish-check`, undefined],
      ["GET", `${TESTS}:tools`, undefined],
      ["GET", `${TESTS}:reviewer`, undefined],
      ["POST", `${RUNS}/r1/checks:overrule`, { trial: 1, check: 2, right: true }],
    ]);
  });

  it("percent-encodes ids so one cannot address another route", async () => {
    const { tests, calls } = setup();
    await tests.get("../keys");
    await tests.getRun("a?b");

    expect(calls.map(([, url]) => url)).toEqual([
      `${TESTS}/..%2Fkeys`,
      `${RUNS}/a%3Fb`,
    ]);
  });
});
