/**
 * The last good config on disk, so a restart while Xiakra is unreachable keeps working.
 *
 * The file uses the field names of the Python SDK's `CachedConfig`, so one cache folder can be
 * read by either SDK. Mirrors `hiro_ai.connect._cache`.
 */

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { warn } from "../observe/log";
import { scalar } from "./http";

export const DEFAULT_APPROVAL_TIMEOUT_SECONDS = 600;

export type FailMode = "open" | "closed";
export type FailModes = { guardrails: FailMode; approvals: FailMode };
export type ApprovalRule = { tool_pattern: string; outcome: string };
export type JsonSchema = Record<string, unknown>;
/** A Xiakra-managed tool as the config serves it. */
export type ManagedToolEntry = {
  key: string;
  name?: string;
  description?: string;
  input_schema?: JsonSchema;
  [field: string]: unknown;
};

export type GateFields = {
  tools: ManagedToolEntry[];
  /** `null` when no guardrail checks are configured for this environment. */
  guardrails: Record<string, unknown> | null;
  /** Tool patterns whose calls are checked with Xiakra before they run. */
  approval_rules: ApprovalRule[];
  fail_modes: FailModes;
  approval_timeout_seconds: number;
};

export type CachedConfig = {
  agent_id: string;
  version: number;
  etag: string;
  instructions: string;
  variables: Record<string, string>;
  fetched_at: string;
} & GateFields;

const PREFIX = "@hiro-ai/sdk/connect";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function failMode(value: unknown, fallback: FailMode): FailMode {
  return value === "open" || value === "closed" ? value : fallback;
}

export function cachePath(cacheDir: string, agentId: string): string {
  return join(cacheDir, `${agentId}.json`);
}

/** The tool and gate fields of a config body or cache file, tolerating older shapes. */
export function gateFields(raw: Record<string, unknown>): GateFields {
  const modes = isRecord(raw.fail_modes) ? raw.fail_modes : {};
  const timeout = raw.approval_timeout_seconds;
  return {
    tools: records(raw.tools).filter((tool) => typeof tool.key === "string" && tool.key) as ManagedToolEntry[],
    guardrails: isRecord(raw.guardrails) ? raw.guardrails : null,
    approval_rules: records(raw.approval_rules)
      .filter((rule) => rule.tool_pattern)
      .map((rule) => ({
        tool_pattern: String(rule.tool_pattern),
        outcome: scalar(rule.outcome) ?? "",
      })),
    fail_modes: {
      guardrails: failMode(modes.guardrails, "open"),
      approvals: failMode(modes.approvals, "closed"),
    },
    approval_timeout_seconds:
      typeof timeout === "number" && Number.isInteger(timeout) && timeout > 0
        ? timeout
        : DEFAULT_APPROVAL_TIMEOUT_SECONDS,
  };
}

export function stringVariables(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, scalar(item) ?? JSON.stringify(item) ?? ""])
  );
}

export function parseCache(raw: unknown, agentId: string): CachedConfig | undefined {
  if (!isRecord(raw) || raw.agent_id !== agentId) return undefined;
  const variables = stringVariables(raw.variables);
  const version = Number(raw.version);
  if (variables === undefined || !Number.isInteger(version)) return undefined;
  const etag = scalar(raw.etag);
  const instructions = scalar(raw.instructions);
  if (etag === undefined || instructions === undefined) return undefined;
  return {
    agent_id: agentId,
    version,
    etag,
    instructions,
    variables,
    fetched_at: scalar(raw.fetched_at) ?? "",
    ...gateFields(raw),
  };
}

/** The cached config for `agentId`, or `undefined` when missing, corrupt or someone else's. */
export async function readCache(path: string, agentId: string): Promise<CachedConfig | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      warn(`${PREFIX}: ignoring an unreadable Xiakra config cache at ${path}.`);
    }
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    warn(`${PREFIX}: ignoring an unreadable Xiakra config cache at ${path}.`);
    return undefined;
  }
  const cached = parseCache(raw, agentId);
  if (cached === undefined) {
    warn(`${PREFIX}: ignoring a Xiakra config cache at ${path} that is not for this agent.`);
  }
  return cached;
}

/** Write `cached` atomically (temp file, then rename). Never rejects. */
export async function writeCache(path: string, cached: CachedConfig): Promise<void> {
  const folder = dirname(path);
  const temp = join(folder, `.xiakra-${randomBytes(6).toString("hex")}.tmp`);
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(temp, JSON.stringify(cached), "utf-8");
    await rename(temp, path);
  } catch {
    await unlink(temp).catch(() => undefined);
    warn(`${PREFIX}: could not write the Xiakra config cache at ${path}.`);
  }
}
