/**
 * The workspace root. The generated module re-exports this with one typed
 * property per agent; this module provides the runtime accessor for agents that
 * did not exist when the client was generated.
 */

import { createGuardrails } from "./resources/guardrails";
import {
  createAgent,
  createIsolatedAgent,
  type AgentHandle,
  type AgentIdentity,
  type IsolatedAgentHandle,
} from "./agent";
import {
  AGENTS_PATH,
  API_BASE_ENV,
  API_KEY_ENV,
  DEFAULT_PRODUCT,
  HTTP_PATCH,
  HTTP_POST,
  PRODUCT_ENV,
  SECRET_KEY_PREFIXES,
  UUID_PATTERN,
} from "./constants";
import { requireBaseUrl } from "./base-url";
import { AgentIdError } from "./errors";
import { hideApiKey, hiroFetch, type ClientConfig, type HiroRequestInit } from "./http";
import { createRaw } from "./raw";
import { readEnv } from "./runtime";
import { segment, type Call } from "./resources/base";
import {
  createAlerts,
  createCatalog,
  createApprovals,
  createDocuments,
  createInstances,
  createCodeExec,
  createManifest,
  createSkills,
  createTools,
  createWorkspaceConversations,
  createWorkspaceFeedback,
  createWorkspaceMemory,
} from "./resources/workspace";
import { createConnectors } from "./resources/connectors";
import { createTemplates } from "./resources/templates";
import { createAgentSpecs } from "./resources/agent-spec";
import { createIncidents, createOperations, createPolicy, createReceipts } from "./resources/governance";
import { createSharedWorkspace } from "./resources/shared-context";
import type { JsonObject } from "./types";

export type ClientOptions = Partial<ClientConfig>;

const agentIdMessage = (value: string): string =>
  `"${value}" is not an agent id. An agent is addressed by its id — a UUID like ` +
  `3f1a6c22-0f4e-4b5a-9c3d-2e6f8a1b4c5d — not by its slug or name. Look the id up by ` +
  "slug in client.manifest(), or run `hiro generate` and use the generated handle, " +
  "which already has the id.";

export function resolveConfig(overrides: ClientOptions = {}): ClientConfig {
  const apiKey = overrides.apiKey ?? readEnv(API_KEY_ENV);
  if (apiKey === undefined || apiKey === "") {
    throw new Error(
      `No API key. Set ${API_KEY_ENV} in your environment, or pass { apiKey } to createClient().`
    );
  }
  const inBrowser = typeof document !== "undefined";
  if (inBrowser && SECRET_KEY_PREFIXES.some((prefix) => apiKey.startsWith(prefix))) {
    throw new Error(
      "A secret key must never run in a browser — anyone can read it from your bundle. " +
        "Use a publishable key (hiro_pk_…) for client-side code, and keep the secret key " +
        "on your server."
    );
  }
  return hideApiKey({
    ...overrides,
    apiKey,
    baseUrl: requireBaseUrl(overrides.baseUrl, readEnv(API_BASE_ENV)),
    product: overrides.product ?? readEnv(PRODUCT_ENV) ?? DEFAULT_PRODUCT,
  });
}

/**
 * An id alone still needs an identity; the id doubles as slug and name.
 *
 * A bare string is checked because a slug looks exactly like an id to the compiler, so
 * nothing but its shape distinguishes the two — and an identity built from one could
 * only ever be refused by the server. A generated `AgentIdentity` is passed through
 * unchecked: the generator wrote its id from the manifest, and re-validating it would
 * only refuse an id the API minted in a form this SDK had not anticipated.
 */
function identityOf(idOrIdentity: string | AgentIdentity): AgentIdentity {
  if (typeof idOrIdentity !== "string") return idOrIdentity;
  if (!UUID_PATTERN.test(idOrIdentity)) throw new AgentIdError(agentIdMessage(idOrIdentity));
  return { id: idOrIdentity, slug: idOrIdentity, name: idOrIdentity };
}

export function createClient(overrides: ClientOptions = {}) {
  const config = resolveConfig(overrides);
  const call: Call = <T>(path: string, init: HiroRequestInit = {}) =>
    hiroFetch<T>(path, init, config);
  return {
    config,

    /** Any endpoint the API serves, including the ones this facade does not name. */
    raw: createRaw(config),

    /**
     * A handle for an agent the generated client does not name.
     *
     * Takes an id, never a slug: a slug is only meaningful inside one workspace,
     * and resolving one here would reintroduce the ambiguity `hiro generate`
     * exists to remove.
     */
    agent<Output = JsonObject>(
      idOrIdentity: string | AgentIdentity
    ): AgentHandle<Output> {
      return createAgent<Output>(identityOf(idOrIdentity), config);
    },

    /**
     * The same handle for an agent that isolates data per end user.
     *
     * A bare id carries no isolation mode, so `agent(id)` cannot know to demand an
     * end user and its runtime guard stays dormant. Naming the mode here restores
     * both halves of the guarantee: the compiler requires `{ user }`, and the
     * runtime refuses the call if one arrives without it anyway.
     */
    isolatedAgent<Output = JsonObject>(
      idOrIdentity: string | AgentIdentity
    ): IsolatedAgentHandle<Output> {
      return createIsolatedAgent<Output>(identityOf(idOrIdentity), config);
    },

    agents: {
      list: <T = JsonObject[]>() => hiroFetch<T>(AGENTS_PATH, {}, config),
      create: <T = { id: string }>(spec: JsonObject) =>
        hiroFetch<T>(AGENTS_PATH, { method: HTTP_POST, body: JSON.stringify(spec) }, config),
      /** Change one agent, such as `{ status: "active" }` after its first publish. */
      update: <T = JsonObject>(agentId: string, changes: JsonObject) =>
        hiroFetch<T>(
          `${AGENTS_PATH}/${segment(agentId)}`,
          { method: HTTP_PATCH, body: JSON.stringify(changes) },
          config
        ),
      /** `pause`, `resume` or `archive` many agents, by `agentIds` or a whole team. */
      bulk: <T = JsonObject>(
        action: "pause" | "resume" | "archive",
        target: { agentIds?: string[]; teamId?: string } = {}
      ) =>
        hiroFetch<T>(
          `${AGENTS_PATH}/bulk`,
          {
            method: HTTP_POST,
            body: JSON.stringify({
              action,
              ...(target.agentIds === undefined ? {} : { agent_ids: target.agentIds }),
              ...(target.teamId === undefined ? {} : { team_id: target.teamId }),
            }),
          },
          config
        ),
    },

    skills: createSkills(call),
    tools: createTools(call),
    /** The agent spec format: validate, import as a new draft agent, JSON Schema. */
    agentSpecs: createAgentSpecs(call),
    /** Team and workspace credentials and connections, shared by many agents. */
    connectors: createConnectors(call),
    /** Workspace templates: list, save, install, delete. */
    templates: createTemplates(call),
    /** The MODULE and TOOL vocabularies an agent's capability fields are drawn from. */
    catalog: createCatalog(call),
    codeExec: createCodeExec(call),
    alerts: createAlerts(call),
    approvals: createApprovals(call),
    /** Action receipts: what agents did, across the workspace. */
    receipts: createReceipts(call),
    /** Incident records, notes, and the workspace pause and spend freeze. */
    incidents: createIncidents(call),
    /** Operations view, stop running jobs, and workspace tool switches. */
    operations: createOperations(call),
    /** Policy rules that allow, hold or deny tool calls. */
    policy: createPolicy(call),
    instances: createInstances(call),
    documents: createDocuments(call),
    conversations: createWorkspaceConversations(call),
    feedback: createWorkspaceFeedback(call),
    /** Check text against the workspace guardrail policies. */
    guardrails: createGuardrails(call),
    memory: createWorkspaceMemory(call),
    /** The shared business context: knowledge, facts and tables every agent reads. */
    workspace: createSharedWorkspace(call),
    manifest: createManifest(call),
  };
}

export type HiroClient = ReturnType<typeof createClient>;
