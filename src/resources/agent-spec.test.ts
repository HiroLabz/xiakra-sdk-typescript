import { describe, expect, it, vi } from "vitest";

import { createClient } from "../client";

function client(fetchMock: ReturnType<typeof vi.fn>) {
  return createClient({ apiKey: "hiro_sk_test", baseUrl: "https://api.test", fetch: fetchMock });
}

function bodyAt(fetchMock: ReturnType<typeof vi.fn>, index: number): unknown {
  const init = fetchMock.mock.calls[index]?.[1] as RequestInit | undefined;
  return JSON.parse(init?.body as string) as unknown;
}

function okFetch() {
  return vi.fn().mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
}

describe("tool spec routes", () => {
  it("exports a tool and tests its saved settings", async () => {
    const fetchMock = okFetch();
    const tools = client(fetchMock).tools;
    await tools.spec("tool-1", { format: "json" });
    await tools.testSaved("tool-1", { order_id: "7" });
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "https://api.test/v1/tools/tool-1/spec?format=json",
      "https://api.test/v1/tools/tool-1/test",
    ]);
    expect(bodyAt(fetchMock, 1)).toEqual({
      arguments: { order_id: "7" },
    });
  });

  it("validates with an explicit format", async () => {
    const fetchMock = okFetch();
    await client(fetchMock).agentSpecs.validate("{}", "json");
    expect(bodyAt(fetchMock, 0)).toEqual({
      document: "{}",
      format: "json",
    });
  });
});
