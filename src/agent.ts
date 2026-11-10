/**
 * One agent's capability surface, bound to its id.
 *
 * Every request carries `id`. `slug` and `name` are retained for error messages
 * and doc comments only — resolving by slug would silently reach a different
 * agent when the same code runs against another workspace.
 *
 * `agent_id` on the run body is what selects the agent: the API resolves the body's
 * selector first, then the API key's binding, then the tenant default. So one secret
 * key drives every agent in a workspace, and a key bound to a single agent is still
 * confined to it — naming a sibling is refused as a 404.
 */

import {
  createResources,
  agentBasePath,
  type AgentResources,
  type UsageOptions,
} from "./agent-resources";
import { agentStream, type AgentStream } from "./agent-stream";
import { createChatControls, type IsolatedChatControls } from "./chat-controls";
import { query } from "./resources/base";
import {
  ENABLED_MODULES_FIELD,
  ENABLED_TOOLS_FIELD,
  HTTP_DELETE,
  HTTP_PATCH,
  HTTP_POST,
  INVOKE_PATH,
  RESUME_PATH,
  STREAM_PATH,
  WAND_PATH,
} from "./constants";
import { assertEndUser, principalFor } from "./end-user";
import {
  agentConfig,
  hiroFetch,
  keyHeaders,
  requestOptions,
  type ClientConfig,
  type HiroRequestInit,
  type RequestOptions,
} from "./http";
import { runFields, type KnowledgeOptions, type SchemaOption } from "./run-fields";
import { streamEvents } from "./stream";
import type {
  AgentCapabilities,
  Attachment,
  Channel,
  InvokeRequestBody,
  JsonObject,
  Principal,
  ResumeRequestBody,
  RunResult,
  RuntimeManifest,
} from "./types";

/**
 * The PATCH body for a capability change, omitting whichever list was not given.
 *
 * Sending `enabled_tools: []` where the caller meant "leave tools alone" would widen the
 * agent to every tool, so an omitted field must never reach the wire.
 */
const capabilityChanges = (changes: Partial<AgentCapabilities>): JsonObject => ({
  ...(changes.modules === undefined ? {} : { [ENABLED_MODULES_FIELD]: changes.modules }),
  ...(changes.tools === undefined ? {} : { [ENABLED_TOOLS_FIELD]: changes.tools }),
});

/** What the generator embeds about an agent; only `id` ever reaches the wire. */
export type AgentIdentity = {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  defaultOutputSchema?: string | null;
  /** Set by the generator for an `isolated` agent; drives the runtime guard. */
  isolated?: boolean;
};

/**
 * Which conversation a turn joins: a named one, or a fresh one.
 *
 * `newConversation` is the "new chat" action — the conversation it replaces is closed,
 * not erased, so its transcript stays readable through `client.conversations` while the
 * next turn stops inheriting a thread that has accumulated forever. The two are a union
 * rather than two optional fields because the API refuses the pair with a 422 rather
 * than picking a silent winner, and a compile error says so while it is still cheap.
 */
export type ConversationChoice =
  | { conversation?: string; newConversation?: never }
  | { conversation?: never; newConversation?: boolean };

/** Everything a run carries beyond its message and the conversation it joins. */
type RunFields = {
  /** The end user this run acts for — becomes the request's `principal`. */
  user?: string;
  principal?: Principal;
  /**
   * The client session this turn belongs to; part of conversation resolution.
   *
   * Two sessions of one end user get two conversations, and a run naming no session
   * only continues a conversation that named none either.
   */
  session?: string;
  channel?: Channel;
  /**
   * `false` runs the turn without keeping its content (`POST /v1/agent/invoke` only).
   *
   * No conversation or messages, no reply snippet on the run and spans without inputs or
   * outputs; the run row keeps status, timings, tokens and cost. It runs in a conversation
   * of its own, so it cannot be combined with `conversation`, `session`, `newConversation`
   * or `idempotencyKey`, and `stream()` refuses it (422). The SDK sends no automatic
   * idempotency key with it either, so a turn that fails in transit is not retried:
   * nothing was kept, so call `run` again yourself if you want another try.
   */
  store?: boolean;
  module?: string;
  /** A saved schema's name (default: `default_output_schema`) or a JSON Schema object. */
  schema?: SchemaOption;
  /** Tool names this run may use; narrows the agent's own tools and never adds one. */
  tools?: string[];
  knowledge?: KnowledgeOptions;
  model?: string;
  temperature?: number;
  systemPrompt?: string;
  attachments?: Attachment[];
  /**
   * Replays the first result instead of buying a second charged model call.
   *
   * Sent on `run`, `resume` and `stream`; the first two also get one automatically and
   * are retried under it. `stream()` is one attempt and is never retried: a repeat of a
   * finished run streams back only its stored `status`, `result` and `done` frames.
   */
  idempotencyKey?: string;
};

/**
 * One run, and how it is transported.
 *
 * The {@link RequestOptions} half applies to every call: `signal` cancels it, and
 * `timeoutMs` overrides the client default — measuring the gap between frames rather
 * than the whole run when it is passed to `stream()`.
 */
export type RunOptions = RequestOptions & RunFields & ConversationChoice;

/** `RunOptions` with the end user promoted from optional to required. */
export type IsolatedRunOptions = RunOptions & Required<Pick<RunFields, "user">>;

export type ResumeTarget = { conversation: string; thread: string };

type RunBody = InvokeRequestBody & { agent_id: string };

function defined<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  ) as T;
}

/**
 * One agent's handle, over a config narrowed to that agent.
 *
 * Everything below goes through {@link agentConfig}, so every request a handle makes
 * says which agent it came from — including `fill` and `extract`, whose bodies have
 * nowhere to put a selector and which therefore used to run and bill the API key's
 * default agent whatever handle issued them. A workspace-level call goes through the
 * client's own config and stays agentless.
 */
export function createAgent<Output = JsonObject>(
  identity: AgentIdentity,
  clientConfig: ClientConfig
) {
  const base = agentBasePath(identity.id);
  const config = agentConfig(clientConfig, identity.id);
  const resources: AgentResources = createResources(identity.id, config);
  const call = <T>(path: string, init: HiroRequestInit = {}): Promise<T> =>
    hiroFetch<T>(path, init, config);

  const runBody = (message: string, options: RunOptions = {}): RunBody => {
    assertEndUser(identity, options);
    return defined<RunBody>({
      agent_id: identity.id,
      product: config.product,
      message,
      module: options.module,
      principal: principalFor(options),
      channel: options.channel,
      conversation_id: options.conversation,
      session_id: options.session,
      new_conversation: options.newConversation,
      store: options.store,
      model: options.model,
      temperature: options.temperature,
      system_prompt: options.systemPrompt,
      attachments: options.attachments,
      ...runFields(identity, options),
    });
  };

  const runInit = (
    body: unknown,
    options: RunOptions = {},
    key?: string
  ): HiroRequestInit => ({
    method: HTTP_POST,
    body: JSON.stringify(body),
    ...requestOptions(options),
    ...(key === undefined ? {} : { headers: keyHeaders(key) }),
  });

  const handle = {
    id: identity.id,
    slug: identity.slug,
    name: identity.name,

    /**
     * Run a turn and return only the structured output.
     *
     * `null` when the run paused for human input or was blocked — both ordinary
     * outcomes, and guaranteed for an approval-gated agent. The type says so, so a
     * caller cannot read a field off a paused run without narrowing first; `run()`
     * returns the whole envelope when the status itself is what matters.
     */
    async ask(message: string, options: RunOptions = {}): Promise<Output | null> {
      const result = await this.run(message, options);
      return result.output;
    },

    /** Run a turn and return the whole envelope — status, ids, interrupt, citations. */
    run(message: string, options: RunOptions = {}): Promise<RunResult<Output>> {
      return call<RunResult<Output>>(
        INVOKE_PATH,
        runInit(runBody(message, options), options, options.idempotencyKey)
      );
    },

    /**
     * Run a turn and read its frames as they arrive; `stop()` ends it while connected.
     *
     * `runId` is set once the opening `status` frame has been read, and `result` once the
     * final `result` frame has — with `status: "stopped"` and the partial answer after a stop.
     */
    stream(message: string, options: RunOptions = {}): AgentStream<Output> {
      const body = runBody(message, options);
      const headers = keyHeaders(options.idempotencyKey);
      const events = streamEvents<Output>(STREAM_PATH, body, config, requestOptions(options), headers);
      return agentStream<Output>(events, config);
    },

    /**
     * Answer a human-in-the-loop pause; the API addresses it by conversation + thread.
     *
     * This answers a pause a *tool* opened with a question. A pause on an approval
     * gate is a different thing and this route refuses it with a 422: the graph is
     * waiting on a decision only the approval link can make, so read `interrupt.token`
     * off the paused result and call `client.approvals.approve(token)` instead.
     */
    resume(
      target: ResumeTarget,
      answer: JsonObject | string,
      options: RunOptions = {}
    ): Promise<RunResult<Output>> {
      assertEndUser(identity, options);
      const body = defined<ResumeRequestBody & { agent_id: string }>({
        agent_id: identity.id,
        product: config.product,
        module: options.module,
        conversation_id: target.conversation,
        thread_id: target.thread,
        principal: principalFor(options),
        ...runFields(identity, options),
        ...(typeof answer === "string"
          ? { message: answer }
          : { resume_payload: answer }),
      });
      return call<RunResult<Output>>(RESUME_PATH, runInit(body, options, options.idempotencyKey));
    },

    /** Draft one console field's value with a single model call. */
    async fill(field: string, prompt: string, context?: JsonObject): Promise<string> {
      const result = await call<{ content: string }>(
        WAND_PATH,
        runInit(defined({ generation_type: field, prompt, context }))
      );
      return result.content;
    },

    config: <T = JsonObject>() => call<T>(base),
    configure: <T = JsonObject>(changes: JsonObject) =>
      call<T>(base, { method: HTTP_PATCH, body: JSON.stringify(changes) }),
    delete: () => call<void>(base, { method: HTTP_DELETE }),
    usage: <T = JsonObject>(options: UsageOptions = {}) =>
      call<T>(`${base}/usage${query({ since: options.since })}`),
    /** Explain every blocker and warning before this agent is published. */
    readiness: <T = JsonObject>() => call<T>(`${base}/readiness`),
    /**
     * Resolve the exact model, tools, data sources and delegates a draft or release binds.
     *
     * The only surface that reports both namespaces side by side: `modules` against
     * `requested_tools`/`resolved_tools`, plus the `missing_tools` that make `publishable`
     * false.
     */
    runtimeManifest: <T = RuntimeManifest>(source: "draft" | "published" = "published") =>
      call<T>(`${base}/runtime-manifest${query({ source })}`),

    /**
     * The MODULE keys and the TOOL keys this agent is pinned to.
     *
     * Like `outputSchema` there is no route of its own — both lists live on the agent
     * record — so `get` is a `config()` and `set` is a `configure()`. Wrapping it here
     * keeps callers off two field names that are trivially transposable and catastrophic
     * when they are: the lists were one column until they were split, and the overlap
     * silently stripped every built-in tool from any agent pinned to a module.
     *
     * The assignable values come from `client.catalog.modules()` and
     * `client.catalog.tools()`; an unknown key is refused with a 422.
     */
    capabilities: {
      get: async (): Promise<AgentCapabilities> => {
        const agent = await call<JsonObject>(base);
        return {
          modules: (agent[ENABLED_MODULES_FIELD] as string[] | null) ?? [],
          tools: (agent[ENABLED_TOOLS_FIELD] as string[] | null) ?? [],
        };
      },
      /**
       * Pin this agent's modules, its tools, or both; an omitted list is left alone.
       *
       * One options object rather than two positional arrays: the two vocabularies are
       * not interchangeable, and a positional signature is exactly how a MODULE key ends
       * up in `enabled_tools`. An empty `tools` array means "every tool"; to grant none,
       * pass `[NO_TOOLS_KEY]` as the sole entry.
       */
      set: <T = JsonObject>(changes: Partial<AgentCapabilities>) =>
        call<T>(base, { method: HTTP_PATCH, body: JSON.stringify(capabilityChanges(changes)) }),
    },

    /**
     * The agent's structured output contracts.
     *
     * There is no `/output-schema` route: schemas live on the agent record as
     * `output_schemas` + `default_output_schema`, so reading one is a `config()` and
     * writing one is a `configure()`. Wrapping that here keeps callers off the two
     * field names, which are easy to get subtly wrong.
     */
    outputSchema: {
      get: async <T = JsonObject>(): Promise<T> => {
        const agent = await call<JsonObject>(base);
        return { schemas: agent.output_schemas, default: agent.default_output_schema } as T;
      },
      set: <T = JsonObject>(schemas: JsonObject[], defaultSchema?: string) =>
        call<T>(base, {
          method: HTTP_PATCH,
          body: JSON.stringify({
            output_schemas: schemas,
            ...(defaultSchema === undefined ? {} : { default_output_schema: defaultSchema }),
          }),
        }),
    },

    ...resources,
  };
  return { ...handle, ...createChatControls<Output>(identity, config, handle) };
}

export type AgentHandle<Output = JsonObject> = ReturnType<typeof createAgent<Output>>;

/**
 * The same surface as {@link AgentHandle}, with the end user required on every run.
 *
 * `RunOptions` stops being defaultable, so `agent.ask("hi")` is a compile error
 * rather than a run that silently pools every one of the caller's customers into the
 * tenant's anonymous partition. Everything that does not address an end user —
 * `config`, `usage`, `fill`, the resource collections — is inherited unchanged.
 */
export type IsolatedAgentHandle<Output = JsonObject> = Omit<
  AgentHandle<Output>,
  "ask" | "run" | "stream" | "resume" | keyof IsolatedChatControls<Output>
> & IsolatedChatControls<Output> & {
  ask(message: string, options: IsolatedRunOptions): Promise<Output | null>;
  run(message: string, options: IsolatedRunOptions): Promise<RunResult<Output>>;
  stream(message: string, options: IsolatedRunOptions): AgentStream<Output>;
  resume(
    target: ResumeTarget,
    answer: JsonObject | string,
    options: IsolatedRunOptions
  ): Promise<RunResult<Output>>;
};

/** The handle the generator emits for an agent whose `isolation_mode` is `isolated`. */
export function createIsolatedAgent<Output = JsonObject>(
  identity: AgentIdentity,
  config: ClientConfig
): IsolatedAgentHandle<Output> {
  return createAgent<Output>({ ...identity, isolated: true }, config);
}
