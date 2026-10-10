/**
 * How an agent is configured, versioned and extended.
 *
 * The draft/publish pair is the safe way to change a live agent: `draft.set` stages a
 * sparse change, `publish` promotes it to a numbered version, and `versions.restore`
 * puts an older one back — none of which `configure()` on the handle does, because
 * that writes straight through to the running agent.
 */

import type { JsonObject } from "../types";
import { patch, post, put, query, remove, segment, type Call } from "./base";

export type PromptVariables = Record<string, string>;
/** `POST /versions/{version}/restore` and `/prompts/{name}/{version}/materialize`. */
export type Version = number | string;

/**
 * The model this agent runs on.
 *
 * `set` is an upsert, not a patch — the API requires `model` on every write and
 * resets anything omitted — and `clear` answers 200 with the tenant-level config the
 * agent falls back to rather than an empty 204.
 */
export function createModel(call: Call, base: string) {
  const llm = `${base}/llm`;
  return {
    get: <T = JsonObject>() => call<T>(llm),
    set: <T = JsonObject>(settings: JsonObject) => call<T>(llm, put(settings)),
    clear: <T = JsonObject>() => call<T>(llm, remove()),
  };
}

export function createKeys(call: Call, base: string) {
  const keys = `${base}/keys`;
  return {
    list: <T = JsonObject[]>() => call<T>(keys),
    create: <T = JsonObject>(spec: JsonObject = {}) => call<T>(keys, post(spec)),
    update: <T = JsonObject>(keyId: string, changes: JsonObject) =>
      call<T>(`${keys}/${segment(keyId)}`, patch(changes)),
    /** Mint a replacement and keep the old key working for `grace_hours`. */
    roll: <T = JsonObject>(keyId: string, options: JsonObject = {}) =>
      call<T>(`${keys}/${segment(keyId)}/roll`, post(options)),
    /**
     * Revoke a key. It stops authenticating immediately but the row remains.
     *
     * `list()` keeps returning it with `is_active: false` and a `revoked_at`, because
     * the audit trail of which key was used when outlives the key itself.
     */
    delete: (keyId: string) => call<void>(`${keys}/${segment(keyId)}`, remove()),
  };
}

/** This agent's `<vars.*>` overrides, layered on the tenant defaults. */
export function createVariables(call: Call, base: string) {
  const variables = `${base}/variables`;
  const one = (key: string) => `${variables}/${segment(key)}`;
  return {
    list: <T = JsonObject[]>() => call<T>(variables),
    /** Create or replace this agent's override for `spec.key`. */
    set: <T = JsonObject>(spec: JsonObject) => call<T>(variables, put(spec)),
    get: <T = JsonObject>(key: string) => call<T>(one(key)),
    update: <T = JsonObject>(key: string, changes: JsonObject) => call<T>(one(key), patch(changes)),
    /** Remove the override; the agent falls back to the tenant default. */
    delete: (key: string) => call<void>(one(key), remove()),
  };
}

export function createVersions(call: Call, base: string) {
  const versions = `${base}/versions`;
  return {
    list: <T = JsonObject[]>() => call<T>(versions),
    restore: <T = JsonObject>(version: Version) =>
      call<T>(`${versions}/${segment(String(version))}/restore`, post()),
    /** Restore and immediately publish a new immutable rollback version. */
    rollback: <T = JsonObject>(version: Version, note?: string) =>
      call<T>(
        `${versions}/${segment(String(version))}/rollback`,
        post(note === undefined ? {} : { note }),
      ),
    publishAsTool: <T = JsonObject>(version: Version, spec: JsonObject) =>
      call<T>(`${versions}/${segment(String(version))}/workflow-tool`, post(spec)),
  };
}

export function createDraft(call: Call, base: string) {
  const draft = `${base}/draft`;
  return {
    get: <T = JsonObject>() => call<T>(draft),
    set: <T = JsonObject>(changes: JsonObject) => call<T>(draft, put(changes)),
    /** Answers 200 with the reverted draft, so the caller sees what it fell back to. */
    discard: <T = JsonObject>() => call<T>(draft, remove()),
  };
}

export type SpecGetOptions = {
  format?: "yaml" | "json";
  source?: "draft" | "live" | "version";
  version?: number;
  includeSampleDocuments?: boolean;
  licence?: string;
};

/**
 * This agent as an agent spec document: export, diff and save as the draft.
 *
 * An agent bought on the Marketplace answers 403 `agent_sealed`: buyers can run and change
 * their copy but never export it.
 */
export function createSpec(call: Call, base: string) {
  const spec = `${base}/spec`;
  return {
    get: <T = JsonObject>(options: SpecGetOptions = {}) =>
      call<T>(
        `${spec}${query({
          format: options.format ?? "yaml",
          source: options.source ?? "draft",
          version: options.version,
          include_sample_documents: options.includeSampleDocuments ?? false,
          licence: options.licence ?? "proprietary",
        })}`
      ),
    diff: <T = JsonObject>(document: string) =>
      call<T>(`${spec}/diff`, post({ document, format: null })),
    /** Stage the document as the draft; publishing stays explicit. */
    saveDraft: <T = JsonObject>(document: string) =>
      call<T>(`${spec}/draft`, put({ document, format: null })),
  };
}

export function createSubagents(call: Call, base: string) {
  const subagents = `${base}/subagents`;
  return {
    list: <T = JsonObject[]>() => call<T>(subagents),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(subagents, post(spec)),
    update: <T = JsonObject>(subagentId: string, changes: JsonObject) =>
      call<T>(`${subagents}/${segment(subagentId)}`, patch(changes)),
    delete: (subagentId: string) => call<void>(`${subagents}/${segment(subagentId)}`, remove()),
  };
}

export function createPrompts(call: Call, base: string) {
  const prompts = `${base}/prompts`;
  const named = (name: string) => `${prompts}/${segment(name)}`;
  return {
    list: <T = JsonObject[]>() => call<T>(prompts),
    /** Every version of one prompt, newest first. */
    get: <T = JsonObject>(name: string) => call<T>(named(name)),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(prompts, post(spec)),
    activate: <T = JsonObject>(name: string, version: number) =>
      call<T>(`${named(name)}/activate`, post({ version })),
    render: <T = JsonObject>(name: string, variables: PromptVariables) =>
      call<T>(`${named(name)}/render`, post({ variables })),
    materialize: <T = JsonObject>(name: string, version: Version) =>
      call<T>(`${named(name)}/${segment(String(version))}/materialize`, post()),
    delete: (name: string) => call<void>(named(name), remove()),
  };
}

export function createMcp(call: Call, base: string) {
  const servers = `${base}/mcp-servers`;
  return {
    list: <T = JsonObject[]>() => call<T>(servers),
    get: <T = JsonObject>(serverId: string) => call<T>(`${servers}/${segment(serverId)}`),
    add: <T = JsonObject>(spec: JsonObject) => call<T>(servers, post(spec)),
    update: <T = JsonObject>(serverId: string, changes: JsonObject) =>
      call<T>(`${servers}/${segment(serverId)}`, patch(changes)),
    verify: <T = JsonObject>(serverId: string) =>
      call<T>(`${servers}/${segment(serverId)}/verify`, post()),
    activate: <T = JsonObject>(serverId: string) =>
      call<T>(`${servers}/${segment(serverId)}/activate`, post()),
    deactivate: <T = JsonObject>(serverId: string) =>
      call<T>(`${servers}/${segment(serverId)}/deactivate`, post()),
    /** Answers 200 with `{ deleted: true }` rather than an empty 204. */
    delete: <T = JsonObject>(serverId: string) =>
      call<T>(`${servers}/${segment(serverId)}`, remove()),
    /** Every tool the agent's registered servers currently advertise. */
    tools: <T = JsonObject[]>() => call<T>(`${base}/mcp-tools`),
  };
}

export function createRisk(call: Call, base: string) {
  return {
    /** How exposed this agent is, summarised from its tools, data and approvals. */
    summary: <T = JsonObject>() => call<T>(`${base}/risk-summary`),
  };
}

export function createEnvironment(call: Call, base: string) {
  const environment = `${base}/environment`;
  return {
    get: <T = JsonObject>() => call<T>(environment),
    save: <T = JsonObject>(spec: JsonObject) => call<T>(environment, put(spec)),
    check: <T = JsonObject>() => call<T>(`${environment}/check`, post()),
    delete: () => call<void>(environment, remove()),
  };
}

export function createLessons(call: Call, base: string) {
  const lessons = `${base}/lessons`;
  return {
    list: <T = JsonObject[]>() => call<T>(lessons),
    propose: <T = JsonObject>(spec: JsonObject) => call<T>(lessons, post(spec)),
    update: <T = JsonObject>(lessonId: string, changes: JsonObject) =>
      call<T>(`${lessons}/${segment(lessonId)}`, patch(changes)),
    test: <T = JsonObject>(lessonId: string, example: JsonObject) =>
      call<T>(`${lessons}/${segment(lessonId)}/test`, post(example)),
    approve: <T = JsonObject>(lessonId: string) =>
      call<T>(`${lessons}/${segment(lessonId)}/approve`, post()),
    reject: <T = JsonObject>(lessonId: string) =>
      call<T>(`${lessons}/${segment(lessonId)}/reject`, post()),
    retire: <T = JsonObject>(lessonId: string) =>
      call<T>(`${lessons}/${segment(lessonId)}/retire`, post()),
  };
}

/**
 * Promote the staged draft to a numbered version.
 *
 * The body is required even when empty: the route declares `AgentPublishIn`, so
 * omitting it entirely is a 422 rather than a publish with no note.
 */
export function createPublish(call: Call, base: string) {
  return <T = JsonObject>(note?: string) =>
    call<T>(`${base}/publish`, post(note === undefined ? {} : { note }));
}

/** Which published version of each skill this agent is held to. */
export function createSkillPins(call: Call, base: string) {
  const pins = `${base}/skill-pins`;
  return {
    list: <T = JsonObject[]>() => call<T>(pins),
    /** Hold the agent to one published version. Needs `manage_agents`; built-in skills cannot be pinned. */
    pin: <T = JsonObject>(skillId: string, version: number) =>
      call<T>(`${pins}/${segment(skillId)}`, put({ version })),
    /** Let the agent follow the skill's latest published version again. */
    unpin: (skillId: string) => call<void>(`${pins}/${segment(skillId)}`, remove()),
  };
}

/**
 * Copy this agent's setup into a new draft named "<name> copy".
 *
 * No credential, knowledge content or end-user data comes across. Returns the setup
 * checklist, like an import. Needs `manage_agents`.
 */
export function createDuplicate(call: Call, base: string) {
  return <T = JsonObject>() => call<T>(`${base}/duplicate`, post());
}
