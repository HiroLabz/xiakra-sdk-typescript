/** A fake Xiakra for the connect tests: a `fetch` that serves a config and records every call. */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type ConnectOptions } from "./index";
import type { ConnectedAgent } from "./agent";

export const AGENT = "agent_123";
export const BASE = "https://api.example.test";

export type Seen = { method: string; path: string; headers: Headers; body: unknown };
export type Answer = Response | Record<string, unknown> | ((seen: Seen) => Response | Record<string, unknown>);

export const TOOL = {
  key: "slack_get_message",
  name: "slack_get_message",
  description: "Read one Slack message.",
  input_schema: { type: "object", properties: { channel: { type: "string" } } },
};

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function config(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agent_id: AGENT,
    version: 3,
    instructions: "Be kind.",
    variables: {},
    tools: [TOOL],
    guardrails: null,
    approval_rules: [],
    approval_timeout_seconds: 600,
    fail_modes: { guardrails: "open", approvals: "closed" },
    gateway: { enabled: false },
    ...overrides,
  };
}

/** Thrown by a route to look like a network failure, the way `fetch` rejects. */
export const down = (): never => {
  throw new TypeError("fetch failed");
};

export class Server {
  readonly requests: Seen[] = [];

  constructor(
    public config: Record<string, unknown> | ((seen: Seen) => Response) = {},
    public routes: Record<string, Answer> = {}
  ) {}

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const raw = init?.body;
    const seen: Seen = {
      method: init?.method ?? "GET",
      path: url.pathname,
      headers: new Headers(init?.headers),
      body: typeof raw === "string" ? (JSON.parse(raw) as unknown) : undefined,
    };
    this.requests.push(seen);
    await Promise.resolve();
    if (seen.path.endsWith("/config")) {
      return typeof this.config === "function" ? this.config(seen) : json(200, this.config, { ETag: 'W/"c:3"' });
    }
    for (const [suffix, answer] of Object.entries(this.routes)) {
      if (!seen.path.endsWith(suffix)) continue;
      const result = typeof answer === "function" ? answer(seen) : answer;
      return result instanceof Response ? result : json(200, result);
    }
    return json(200, {});
  };

  bodies(suffix: string): unknown[] {
    return this.requests.filter((seen) => seen.path.endsWith(suffix)).map((seen) => seen.body);
  }
}

export const HELD = [{ tool_pattern: "issue_*", outcome: "require_approval" }];

/** A server whose config holds calls to `issue_*` for approval. */
export function holding(routes: Record<string, Answer>, overrides: Record<string, unknown> = {}): Server {
  return new Server(config({ approval_rules: HELD, ...overrides }), routes);
}

export async function tempDir(): Promise<{ path: string; remove: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "xiakra-connect-"));
  return { path, remove: () => rm(path, { recursive: true, force: true }) };
}

/** A connected agent on the fake server: no polling, no background reports, no real sleeps. */
export function connected(server: Server, cacheDir: string, options: ConnectOptions = {}): Promise<ConnectedAgent> {
  return connect({
    agentId: AGENT,
    apiKey: "sk_test",
    baseUrl: BASE,
    fallbackInstructions: "From code.",
    cacheDir,
    fetch: server.fetch,
    startPolling: false,
    sleep: () => Promise.resolve(),
    ...options,
  });
}
