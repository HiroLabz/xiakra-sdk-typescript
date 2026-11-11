import { describe, expect, it, vi } from "vitest";

import { createClient } from "../client";

const AGENT = "00000000-0000-4000-8000-000000000001";

function setup() {
  const fetchMock = vi
    .fn()
    .mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
  const client = createClient({ apiKey: "hiro_sk_test", baseUrl: "https://api.test", fetch: fetchMock });
  const sent = () =>
    fetchMock.mock.calls.map((call) => {
      const init = call[1] as RequestInit | undefined;
      return [
        init?.method ?? "GET",
        String(call[0]).replace("https://api.test", ""),
        init?.body === undefined ? undefined : (JSON.parse(init.body as string) as unknown),
      ];
    });
  return { client, sent };
}

describe("feedback.comment", () => {
  it("posts a comment on a run, span or conversation to /v1/comments", async () => {
    const { client, sent } = setup();
    await client.agent(AGENT).feedback.comment("run", "run_1", "Looks wrong");
    expect(sent()).toEqual([
      ["POST", "/v1/comments", { target_kind: "run", target_id: "run_1", body: "Looks wrong" }],
    ]);
  });
});

describe("guardrails.check", () => {
  it("posts text with the stage and policy only when given", async () => {
    const { client, sent } = setup();
    await client.guardrails.check("hello");
    await client.guardrails.check("a@b.c", { stage: "output", policyId: "pol_1" });
    expect(sent()).toEqual([
      ["POST", "/v1/guardrails/check", { text: "hello" }],
      ["POST", "/v1/guardrails/check", { text: "a@b.c", stage: "output", policy_id: "pol_1" }],
    ]);
  });
});
