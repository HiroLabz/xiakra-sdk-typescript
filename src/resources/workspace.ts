/**
 * Collections that belong to the workspace, not to any one agent.
 *
 * These hang off the client rather than an agent handle because their paths carry no
 * agent id — a skill or an HTTP tool is defined once and referenced by many agents.
 */

import {
  ALERTS_PATH,
  APPROVALS_PATH,
  APPROVE_DECISION,
  CONVERSATIONS_PATH,
  DEFAULT_SEARCH_LIMIT,
  DENY_DECISION,
  DOCUMENTS_PATH,
  EXTRACT_PATH,
  FEEDBACK_PATH,
  HTTP_POST,
  INGEST_PATH,
  INSTANCES_PATH,
  LIMIT_PARAM,
  MANIFEST_PATH,
  MEMORY_SEARCH_PATH,
  SKILLS_PATH,
  TENANT_PATH,
  TOOLS_PATH,
} from "../constants";
import { requestOptions, type RequestOptions } from "../http";
import type { JsonObject, ModuleInfo, NiruSyncResult, ToolInfo } from "../types";
import { extractForm, uploadForm, type DocumentUpload, type ExtractRequest } from "../upload";
import { createConversationBranches } from "./branches";
import {
  page,
  patch,
  post,
  put,
  query,
  remove,
  segment,
  type Call,
  type CloseThreadOptions,
  type PageOptions,
  type QueryValue,
  type SearchOptions,
} from "./base";

const CODE_EXEC_PATH = "/v1/code-exec";

/** The four workspace collections that are plain list/get/create/update/delete. */
function collection(call: Call, root: string) {
  const one = (id: string) => `${root}/${segment(id)}`;
  return {
    list: <T = JsonObject[]>() => call<T>(root),
    get: <T = JsonObject>(id: string) => call<T>(one(id)),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(root, post(spec)),
    update: <T = JsonObject>(id: string, changes: JsonObject) => call<T>(one(id), patch(changes)),
    delete: (id: string) => call<void>(one(id), remove()),
  };
}

export function createSkills(call: Call) {
  const one = (id: string) => `${SKILLS_PATH}/${segment(id)}`;
  return {
    ...collection(call, SKILLS_PATH),
    /** Every saved version of one skill, newest first. */
    versions: <T = JsonObject[]>(id: string) => call<T>(`${one(id)}/versions`),
    /** Turn a creator conversation into an editable skill draft. */
    generate: <T = JsonObject>(messages: JsonObject[], draft?: JsonObject) =>
      call<T>(
        `${SKILLS_PATH}/creator/generate`,
        post({ messages, ...(draft === undefined ? {} : { draft }) })
      ),
    /**
     * Execute one example against the exact saved revision.
     *
     * `context` states what the agent would ALREADY know when the skill runs — an order
     * date the conversation supplied, a customer's plan — as facts rather than as
     * substitutions. Skills are loaded verbatim, so filling a placeholder in the content
     * to make a test pass would prove something the published skill does not do. At most
     * 20 fields, 500 characters per value, string values only.
     */
    test: <T = JsonObject>(
      id: string,
      testInput: string,
      expectedBehavior?: string,
      context?: Record<string, string>
    ) =>
      call<T>(
        `${one(id)}/test`,
        post({
          test_input: testInput,
          ...(expectedBehavior === undefined ? {} : { expected_behavior: expectedBehavior }),
          ...(context === undefined ? {} : { context }),
        })
      ),
    /** Publish the revision represented by a successful test attestation. */
    publish: <T = JsonObject>(id: string, testAttestation: string) =>
      call<T>(`${one(id)}/publish`, post({ test_attestation: testAttestation })),
    /**
     * Bring the published skills in line with Niru, the personal assistant: sends the ones it
     * lacks, removes the ones it should no longer have. A workspace admin maintenance action;
     * it takes no body. Answers `{ synced, removed, refused: [{ id, name, reason }], pending }`.
     */
    niruSync: <T = NiruSyncResult>() => call<T>(`${SKILLS_PATH}/niru-sync`, post()),
  };
}

export function createTools(call: Call) {
  return {
    ...collection(call, TOOLS_PATH),
    /** Execute an exact draft configuration through the server's runtime guards. */
    test: <T = JsonObject>(config: JsonObject, args: JsonObject = {}) =>
      call<T>(`${TOOLS_PATH}/test`, post({ config, arguments: args })),
    /** Execute a published workflow tool in test mode and receive activation proof. */
    testWorkflow: <T = JsonObject>(toolId: string, message: string) =>
      call<T>(`${TOOLS_PATH}/${segment(toolId)}/test-workflow`, post({ message })),
    /** Test a saved web request tool with its stored settings (bought tools too). */
    testSaved: <T = JsonObject>(toolId: string, args: Record<string, string>) =>
      call<T>(`${TOOLS_PATH}/${segment(toolId)}/test`, post({ arguments: args })),
    /** One tool the workspace built, as a `kind: Tool` spec document. */
    spec: <T = JsonObject>(toolId: string, options: { format?: "yaml" | "json" } = {}) =>
      call<T>(`${TOOLS_PATH}/${segment(toolId)}/spec${query({ format: options.format ?? "yaml" })}`),
  };
}

/**
 * The two vocabularies an agent's capability fields are chosen from.
 *
 * Read-only, and deliberately not hung off `createTools`: `client.tools` is bound to
 * `/v1/tools`, the workspace's own HTTP tools, so a `catalog()` there would reach a
 * different root and leave `tools.list()` and `tools.catalog()` answering about unrelated
 * things.
 *
 * The split is the point. `modules()` returns MODULE keys, which govern stage-1 routing
 * and belong in `enabled_modules`; `tools()` returns TOOL keys, which govern stage-2
 * assembly and belong in `enabled_tools`. Assigning one where the other is expected is a
 * 422, and before the two lists were split it was silent.
 */
export function createCatalog(call: Call) {
  return {
    /** Every MODULE this workspace can route to, assignable as `enabled_modules`. */
    modules: <T = ModuleInfo[]>() => call<T>(`${TENANT_PATH}/modules`),
    /**
     * Every TOOL this workspace can assemble, assignable as `enabled_tools`.
     *
     * Built-in tools, each loaded plugin's capability tools, and the workspace's own
     * user-defined tools. An empty `enabled_tools` already means all of them, so assign
     * the keys here only to narrow that.
     */
    tools: <T = ToolInfo[]>() => call<T>(`${TENANT_PATH}/tools`),
    /** Which model and search providers this workspace has configured and ready. */
    providersStatus: <T = JsonObject>() => call<T>(`${TENANT_PATH}/providers/status`),
  };
}

/** The workspace's Python requirements for the code runner. */
export function createCodeExec(call: Call) {
  const requirements = `${CODE_EXEC_PATH}/requirements`;
  return {
    requirements: <T = JsonObject>() => call<T>(requirements),
    setRequirements: <T = JsonObject>(spec: JsonObject) => call<T>(requirements, put(spec)),
  };
}

export function createAlerts(call: Call) {
  return {
    ...collection(call, ALERTS_PATH),
    /** Which event types exist, and the config keys each one reads. */
    catalog: <T = JsonObject>() => call<T>(`${ALERTS_PATH}/catalog`),
  };
}

/**
 * The human-in-the-loop pause, addressed by the single-use token from the approval link.
 *
 * The token is the credential — these two routes take no API key — so it reaches the
 * SDK from wherever the notification landed, and is burnt by the first decision.
 */
export function createApprovals(call: Call) {
  const one = (token: string) => `${APPROVALS_PATH}/${segment(token)}`;
  const decide = <T>(token: string, decision: string, values?: JsonObject, note?: string) =>
    call<T>(one(token), post({ decision, values: values ?? {}, ...(note === undefined ? {} : { note }) }));
  return {
    /** What is being asked, the form to fill in, and when the token expires. */
    get: <T = JsonObject>(token: string) => call<T>(one(token)),
    /** The workspace approval inbox, for a signed-in reviewer's API key (not a token). */
    list: <T = JsonObject>(
      filters: { status?: string; agentId?: string; tool?: string; olderThanMinutes?: number } = {}
    ) =>
      call<T>(
        `${APPROVALS_PATH}${query({
          status: filters.status,
          agent_id: filters.agentId,
          tool: filters.tool,
          older_than_minutes: filters.olderThanMinutes,
        })}`
      ),
    /** Decide an inbox item by id: `approve`, `deny` or `edit` with `editedAction`. */
    decide: <T = JsonObject>(
      approvalId: string,
      decision: "approve" | "deny" | "edit",
      options: { editedAction?: { name: string; args: JsonObject }; note?: string } = {}
    ) =>
      call<T>(
        `${APPROVALS_PATH}/${segment(approvalId)}/decide`,
        post({
          decision,
          ...(options.editedAction === undefined ? {} : { edited_action: options.editedAction }),
          ...(options.note === undefined ? {} : { note: options.note }),
        })
      ),
    approve: <T = JsonObject>(token: string, values?: JsonObject, note?: string) =>
      decide<T>(token, APPROVE_DECISION, values, note),
    reject: <T = JsonObject>(token: string, note?: string) =>
      decide<T>(token, DENY_DECISION, undefined, note),
  };
}

/** Every document in the workspace, across agents. */
export function createDocuments(call: Call) {
  const one = (documentId: string) => `${DOCUMENTS_PATH}/${segment(documentId)}`;
  return {
    list: <T = JsonObject>(options: PageOptions = {}) => call<T>(`${DOCUMENTS_PATH}${page(options)}`),
    get: <T = JsonObject>(documentId: string) => call<T>(one(documentId)),
    /** Re-fetch a URL-sourced document and re-index it. */
    refresh: <T = JsonObject>(documentId: string) => call<T>(`${one(documentId)}/refresh`, post()),
    /** Upload one document, or hand the API a URL to fetch. Multipart, never JSON. */
    add: <T = JsonObject>(document: DocumentUpload, options: RequestOptions = {}) =>
      call<T>(DOCUMENTS_PATH, {
        method: HTTP_POST,
        body: uploadForm(document),
        ...requestOptions(options),
      }),
    search: <T = JsonObject>(text: string, options: SearchOptions = {}) =>
      call<T>(
        `${DOCUMENTS_PATH}/search`,
        post({ query: text, limit: options.limit ?? DEFAULT_SEARCH_LIMIT, end_user: options.user })
      ),
    /**
     * Multipart, and one of the two routes that deduplicate on `Idempotency-Key`.
     *
     * Reading a long document is the call most likely to outlive the client's default
     * timeout, so `{ timeoutMs }` here is the override that matters most.
     */
    extract: <T = JsonObject>(request: ExtractRequest, options: RequestOptions = {}) =>
      call<T>(EXTRACT_PATH, {
        method: HTTP_POST,
        body: extractForm(request),
        ...requestOptions(options),
      }),
    delete: (documentId: string) => call<void>(one(documentId), remove()),
  };
}

/** Conversations across the workspace; an agent handle scopes the same data to one agent. */
export function createWorkspaceConversations(call: Call) {
  const one = (conversationId: string) => `${CONVERSATIONS_PATH}/${segment(conversationId)}`;
  return {
    ...createConversationBranches(call),
    list: <T = JsonObject>(options: PageOptions = {}) =>
      call<T>(`${CONVERSATIONS_PATH}${page(options)}`),
    get: <T = JsonObject>(conversationId: string) => call<T>(one(conversationId)),
    messages: <T = JsonObject>(conversationId: string, options: PageOptions = {}) =>
      call<T>(`${one(conversationId)}/messages${page(options)}`),
    summary: <T = JsonObject>() => call<T>(`${CONVERSATIONS_PATH}/summary`),
    /**
     * Close a thread; a `transcript` is distilled into the principal's memory.
     *
     * The body is always sent, empty or not: the route declares a request model, so
     * FastAPI requires one even though its single field is optional, and posting
     * nothing at all is a 422.
     */
    closeThread: <T = JsonObject>(
      conversationId: string,
      threadId: string,
      options: CloseThreadOptions = {}
    ) =>
      call<T>(
        `${one(conversationId)}/threads/${segment(threadId)}/close`,
        post({ transcript: options.transcript })
      ),
    delete: (conversationId: string) => call<void>(one(conversationId), remove()),
  };
}

/** Score an answer the agent already gave; the agent handle reads the scores back. */
export function createWorkspaceFeedback(call: Call) {
  return {
    create: <T = JsonObject>(feedback: JsonObject) => call<T>(FEEDBACK_PATH, post(feedback)),
  };
}

/** Workspace-wide memory: search across agents, and bulk-ingest into it. */
export function createWorkspaceMemory(call: Call) {
  return {
    search: <T = JsonObject>(text: string, options: SearchOptions = {}) =>
      call<T>(
        `${MEMORY_SEARCH_PATH}${query({
          q: text,
          end_user: options.user,
          [LIMIT_PARAM]: options.limit ?? DEFAULT_SEARCH_LIMIT,
        })}`
      ),
    ingest: <T = JsonObject>(payload: JsonObject) => call<T>(INGEST_PATH, post(payload)),
  };
}

/** What `hiro generate` reads to emit a typed client. */
export function createManifest(call: Call) {
  return <T = JsonObject>() => call<T>(MANIFEST_PATH);
}

export function createInstances(call: Call) {
  const one = (instanceId: string) => `${INSTANCES_PATH}/${segment(instanceId)}`;
  return {
    list: <T = JsonObject>(filters: Record<string, QueryValue> = {}) =>
      call<T>(`${INSTANCES_PATH}${query(filters)}`),
    get: <T = JsonObject>(instanceId: string) => call<T>(one(instanceId)),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(INSTANCES_PATH, post(spec)),
    update: <T = JsonObject>(instanceId: string, changes: JsonObject) =>
      call<T>(one(instanceId), patch(changes)),
    /** A soft delete: answers 200 with the instance now `stopped`. */
    delete: <T = JsonObject>(instanceId: string) => call<T>(one(instanceId), remove()),
    summary: <T = JsonObject>(filters: Record<string, QueryValue> = {}) =>
      call<T>(`${INSTANCES_PATH}/summary${query(filters)}`),
    events: <T = JsonObject>(instanceId: string, filters: Record<string, QueryValue> = {}) =>
      call<T>(`${one(instanceId)}/events${query(filters)}`),
    emit: <T = JsonObject>(instanceId: string, event: JsonObject) =>
      call<T>(`${one(instanceId)}/events`, post(event)),
    usage: <T = JsonObject>(instanceId: string, options: Record<string, QueryValue> = {}) =>
      call<T>(`${one(instanceId)}/usage${query(options)}`),
    pause: <T = JsonObject>(instanceId: string) => call<T>(`${one(instanceId)}/pause`, post()),
    resume: <T = JsonObject>(instanceId: string) => call<T>(`${one(instanceId)}/resume`, post()),
  };
}
