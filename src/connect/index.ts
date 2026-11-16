/**
 * `connect()`: pull a connected agent's instructions, tools and gates from Xiakra Studio
 * (ADR-0046). `import { connect } from "@hiro-ai/sdk/connect"`.
 *
 * Keep your agent code; edit and publish its instructions in Studio:
 *
 * ```ts
 * const agent = await connect({ fallbackInstructions: "You are a helpful support agent." });
 * const system = agent.instructions; // the version published for this environment
 * ```
 *
 * The key and agent come from `HIRO_OBSERVE_KEY` and `HIRO_AGENT_ID` (or the options); keys
 * made on the connect page carry the scopes `connected:config`, `connected:tools` and
 * `connected:gates`. When observe's `init()` is running, new spans carry
 * `xiakra.config_version`. Mirrors `hiro_ai.connect` in the Python SDK.
 */

import { join } from "node:path";
import { requireBaseUrl } from "../base-url";
import { API_BASE_ENV } from "../constants";
import { ENV_FILE_NAME, OBSERVE_KEY_ENV, readEnvFile } from "../observe/config";
import { runtime } from "../observe/state";
import { ConnectedAgent, type Sleep } from "./agent";
import type { Fetch } from "./http";

export const AGENT_ENV = "HIRO_AGENT_ID";
export const DEFAULT_POLL_SECONDS = 30;
export const DEFAULT_CACHE_DIR = ".xiakra/cache";
export { ATTR_CONFIG_VERSION as CONFIG_VERSION_ATTR } from "../observe/config";
export const MISSING_KEY = `Pass apiKey or set ${OBSERVE_KEY_ENV}.`;
export const MISSING_AGENT = `Pass agentId or set ${AGENT_ENV}.`;

export type ConnectOptions = {
  /** Defaults to `HIRO_AGENT_ID`. */
  agentId?: string;
  /** Defaults to `HIRO_OBSERVE_KEY`, then a `.env` file in the working directory. */
  apiKey?: string;
  /** Defaults to `HIRO_API_BASE`, then `.env`. There is no built-in host. */
  baseUrl?: string;
  /** Served while nothing is published and no cache exists. */
  fallbackInstructions?: string;
  /** How often to look for a new version; at least 1. */
  pollSeconds?: number;
  /** Where the last good config is kept, as `<cacheDir>/<agentId>.json`. */
  cacheDir?: string;
  /** A `fetch` to send requests with; defaults to the global one. */
  fetch?: Fetch;
  /** Whether text and tool arguments may reach Xiakra. Defaults to observe's setting, else true. */
  captureContent?: boolean;
  /** `false` pulls once and never polls or reports this instance on its own. */
  startPolling?: boolean;
  /** How the approval wait sleeps between polls; for tests. */
  sleep?: Sleep;
};

function setting(explicit: string | undefined, name: string, fromFile: Record<string, string>): string {
  for (const candidate of [explicit, process.env[name], fromFile[name]]) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/**
 * Start serving this environment's published instructions.
 *
 * Throws only for missing configuration (key, agent id or API host); never for network errors.
 */
export async function connect(options: ConnectOptions = {}): Promise<ConnectedAgent> {
  const fromFile = readEnvFile(join(process.cwd(), ENV_FILE_NAME));
  const apiKey = setting(options.apiKey, OBSERVE_KEY_ENV, fromFile);
  const agentId = setting(options.agentId, AGENT_ENV, {});
  if (!apiKey) throw new Error(MISSING_KEY);
  if (!agentId) throw new Error(MISSING_AGENT);
  const baseUrl = requireBaseUrl(options.baseUrl, process.env[API_BASE_ENV], fromFile[API_BASE_ENV]);
  const agent = new ConnectedAgent({
    agentId,
    apiKey,
    baseUrl,
    fallbackInstructions: options.fallbackInstructions ?? "",
    pollSeconds: options.pollSeconds ?? DEFAULT_POLL_SECONDS,
    cacheDir: options.cacheDir ?? DEFAULT_CACHE_DIR,
    fetch: options.fetch,
    captureContent: options.captureContent,
    startPolling: options.startPolling ?? true,
    sleep: options.sleep,
  });
  await agent.start();
  runtime.configVersion = agent.versionSource;
  return agent;
}

export { ConnectedAgent, type Gate, type Sleep, type Source } from "./agent";
export type { ApprovalRule, FailMode, FailModes, JsonSchema, ManagedToolEntry } from "./cache";
export {
  GuardResult,
  ToolCallRefusedError,
  ToolDecision,
  type GateOptions,
  type GuardDecision,
  type GuardStage,
  type OnRefuse,
  type ToolArguments,
  type ToolDecisionKind,
} from "./gates";
export { ManagedTool } from "./managed";
export { describe, describeAll, type ToolSpec } from "./tools";
