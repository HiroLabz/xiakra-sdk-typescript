/**
 * What the facade actually reaches, measured by driving it.
 *
 * The previous coverage gate only checked that API paths appeared as strings inside a
 * markdown file, so a document could claim a namespace the SDK had never had. This
 * walks the real client with a recording transport instead: every method is invoked,
 * every URL it produces is captured, and the result is compared against the checked-in
 * `coverage.json` that `apps/api/tests/test_sdk_coverage.py` reads. A namespace that is
 * deleted, renamed or never wired up changes the recording and fails here; a new API
 * endpoint that nobody exposes fails there.
 */

import { describe, expect, it, vi } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "./client";
import { COVERAGE_FILE, normalizePath, PARAM, SENTINEL, walk } from "./coverage";

const coverage = JSON.parse(readFileSync(COVERAGE_FILE, "utf-8")) as {
  facade: string[];
  rawOnly: Record<string, string>;
};

/** `UPDATE_SDK_COVERAGE=1 pnpm test` rewrites the manifest after a deliberate change. */
const updating = process.env.UPDATE_SDK_COVERAGE === "1";

async function reachedPaths(): Promise<string[]> {
  const seen = new Set<string>();
  const fetchMock = vi.fn((url: string | URL) => {
    seen.add(normalizePath(String(url)));
    return Promise.resolve(new Response("{}", { status: 200 }));
  });
  const client = createClient({
    apiKey: "hiro_sk_test",
    baseUrl: "https://api.test",
    fetch: fetchMock as unknown as typeof globalThis.fetch,
  });
  await walk(client);
  return [...seen].sort();
}

describe("the recorded surface", () => {
  it.runIf(updating)("rewrites the manifest from what the facade reaches", async () => {
    const next = { facade: await reachedPaths(), rawOnly: coverage.rawOnly };
    writeFileSync(COVERAGE_FILE, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
  });

  it.skipIf(updating)("matches the checked-in coverage manifest", async () => {
    expect(await reachedPaths()).toEqual([...coverage.facade].sort());
  });

  it("never records an un-substituted path parameter", async () => {
    const reached = await reachedPaths();
    expect(reached.filter((path) => path.includes(SENTINEL))).toEqual([]);
  });

  it("keeps the raw-only list disjoint from the facade", () => {
    const overlap = Object.keys(coverage.rawOnly).filter((path) =>
      coverage.facade.includes(normalizePath(path))
    );
    expect(overlap).toEqual([]);
  });

  it("gives every raw-only path a reason", () => {
    const unexplained = Object.entries(coverage.rawOnly)
      .filter(([, reason]) => reason.trim() === "")
      .map(([path]) => path);
    expect(unexplained).toEqual([]);
  });
});

describe("the raw escape hatch", () => {
  it("reaches a path the facade does not name", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    const client = createClient({
      apiKey: "hiro_sk_test",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    await client.raw.post("/v1/principals/merge", { source_id: "a", target_id: "b" });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.test/v1/principals/merge");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ source_id: "a", target_id: "b" }));
  });

  it("carries the client's auth like every other call", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    const client = createClient({
      apiKey: "hiro_sk_secret",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    await client.raw.get("/v1/fleet/health");

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer hiro_sk_secret");
  });

  it("sends no body when none is given", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    const client = createClient({
      apiKey: "hiro_sk_test",
      baseUrl: "https://api.test",
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });

    await client.raw.delete("/v1/tools/abc");

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body).toBeUndefined();
  });
});

describe("path normalisation", () => {
  it("collapses a substituted id back to a parameter", () => {
    expect(normalizePath(`https://api.test/v1/agents/${SENTINEL}/runs/${SENTINEL}`)).toBe(
      `/v1/agents/${PARAM}/runs/${PARAM}`
    );
  });

  it("drops the query string, which no route is keyed by", () => {
    expect(normalizePath("https://api.test/v1/agents?limit=10")).toBe("/v1/agents");
  });

  it("treats an OpenAPI template and a driven path as the same route", () => {
    expect(normalizePath("/v1/agents/{agent_id}/tables/{table_id}")).toBe(
      `/v1/agents/${PARAM}/tables/${PARAM}`
    );
  });
});
