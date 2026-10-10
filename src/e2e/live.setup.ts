/**
 * Fixtures for the live suite: the env gate, and the workspace it needs.
 *
 * The whole suite skips unless `HIRO_E2E_BASE_URL` names a running API, mirroring
 * `apps/api/tests/e2e/`. Provisioning is idempotent — the two agents are addressed
 * by a fixed slug and reused when they already exist — so the suite is re-runnable
 * against the same workspace rather than leaking a new agent per run.
 *
 *   HIRO_E2E_BASE_URL=http://localhost:8010 HIRO_API_KEY=hiro_sk_live_… pnpm test
 */

import { createClient, type HiroClient } from "../client";
import { ISOLATED_MODE } from "../constants";
import { HiroError } from "../errors";
import { readEnv } from "../runtime";
import type { JsonObject, Manifest, ManifestAgent } from "../types";

export const BASE_URL_ENV = "HIRO_E2E_BASE_URL";
export const API_KEY_ENV = "HIRO_API_KEY";

export const SHARED_SLUG = "sdk-e2e-shared";
export const ISOLATED_SLUG = "sdk-e2e-isolated";
export const SHARED_PROPERTY = "sdkE2eShared";
export const ISOLATED_PROPERTY = "sdkE2eIsolated";

export const ALICE = "sdk-e2e-alice";
export const BOB = "sdk-e2e-bob";

/** A real model call runs behind most of these, so the default 5s is not enough. */
export const LIVE_TIMEOUT_MS = 120_000;

export const OUTPUT_SCHEMA_NAME = "e2e_answer";
const OUTPUT_SCHEMA = {
  name: OUTPUT_SCHEMA_NAME,
  fields: [{ name: "answer", type: "string", required: true }],
};

const AGENT_SPECS = [
  { slug: SHARED_SLUG, name: "SDK E2E Shared", isolation_mode: "shared" },
  { slug: ISOLATED_SLUG, name: "SDK E2E Isolated", isolation_mode: ISOLATED_MODE },
] as const;

const SYSTEM_PROMPT = "You are a terse test agent. Answer in one short sentence.";

export const baseUrl = readEnv(BASE_URL_ENV)?.replace(/\/+$/, "");
export const apiKey = readEnv(API_KEY_ENV);

/** True only when both halves of the credential are present. */
export const live = Boolean(baseUrl) && Boolean(apiKey);

/**
 * A client for this workspace, carrying the product the API key is issued for.
 *
 * Without it every run path answers 403 — which is exactly why `hiro generate`
 * bakes the manifest's slug into the emitted client. A hand-built `createClient()`
 * falls back to the package default instead, so the suite reads the real slug the
 * same way the generator does.
 */
export function liveClient(product?: string): HiroClient {
  return createClient(product === undefined ? { apiKey, baseUrl } : { apiKey, baseUrl, product });
}

type AgentRecord = { id: string; slug: string; isolation_mode?: string } & JsonObject;

async function findAgent(client: HiroClient, slug: string): Promise<AgentRecord | undefined> {
  const agents = await client.agents.list<AgentRecord[]>();
  return agents.find((agent) => agent.slug === slug);
}

/**
 * One agent, created if absent and corrected if it drifted.
 *
 * The isolation mode is re-asserted on every run because getting it wrong is the
 * failure this suite exists to catch: a shared agent standing in for the isolated
 * one would make the cross-user assertions pass while proving nothing.
 */
async function ensureAgent(
  client: HiroClient,
  spec: (typeof AGENT_SPECS)[number]
): Promise<AgentRecord> {
  const existing = await findAgent(client, spec.slug);
  const desired = {
    isolation_mode: spec.isolation_mode,
    system_prompt: SYSTEM_PROMPT,
    output_schemas: [OUTPUT_SCHEMA],
    default_output_schema: null,
  };
  if (existing === undefined) {
    return await client.agents.create<AgentRecord>({ ...spec, ...desired });
  }
  return await client.agent(existing.id).configure<AgentRecord>(desired);
}

export type LiveWorkspace = {
  client: HiroClient;
  manifest: Manifest;
  shared: ManifestAgent;
  isolated: ManifestAgent;
};

function manifestAgent(manifest: Manifest, slug: string): ManifestAgent {
  const agent = manifest.agents.find((entry) => entry.slug === slug);
  if (agent === undefined) throw new Error(`The manifest does not name "${slug}".`);
  return agent;
}

/** Provision (or adopt) the two agents and read the workspace back through the manifest. */
export async function provision(): Promise<LiveWorkspace> {
  const bootstrap = liveClient();
  for (const spec of AGENT_SPECS) await ensureAgent(bootstrap, spec);
  const manifest = await bootstrap.manifest<Manifest>();
  return {
    client: liveClient(manifest.product),
    manifest,
    shared: manifestAgent(manifest, SHARED_SLUG),
    isolated: manifestAgent(manifest, ISOLATED_SLUG),
  };
}

/** The typed error a call raised, or `undefined` when it unexpectedly succeeded. */
export async function errorFrom(call: () => Promise<unknown>): Promise<HiroError | undefined> {
  try {
    await call();
    return undefined;
  } catch (error) {
    return error instanceof HiroError ? error : undefined;
  }
}

export const unique = (prefix: string): string => `${prefix}_${Date.now().toString(36)}`;
