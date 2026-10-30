/**
 * The API's wire shapes, transcribed from the FastAPI schemas.
 *
 * Kept separate from the runtime so a change in `apps/api/src/hiro_ai/schemas`
 * has exactly one place to land here.
 */

import {
  CHANNELS,
  CONFIG_SOURCES,
  INVOKE_STATUSES,
  ISOLATION_MODES,
  SHAPING_STATUSES,
  TOOL_SOURCES,
} from "./constants";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = Record<string, unknown>;

export type PrincipalKind = "user" | "visitor" | "lead" | "system";

/** `domain/envelope.Principal` — the end user a run acts for. */
export type Principal = {
  kind?: PrincipalKind;
  id?: string | null;
  verified?: boolean;
  email?: string | null;
  phone?: string | null;
};

/** `domain/conversation.Channel` — any other value is refused with a 422. */
export type Channel = (typeof CHANNELS)[number];

/** `domain/isolation.IsolationMode` — `isolated` agents partition data per end user. */
export type IsolationMode = (typeof ISOLATION_MODES)[number];

/** `schemas/structured_io.Attachment` — base64 media, no data-URL prefix. */
export type Attachment = { mime_type: string; data: string; filename?: string };

/** `schemas/agent.InvokeRequest`. `product` is required and checked against the key. */
export type InvokeRequestBody = {
  product: string;
  module?: string;
  message?: string;
  principal?: Principal;
  channel?: Channel;
  conversation_id?: string;
  session_id?: string;
  new_conversation?: boolean;
  store?: boolean;
  resume_payload?: JsonObject;
  capabilities?: string[];
  model?: string;
  temperature?: number;
  system_prompt?: string;
  output_schema?: string;
  /** A JSON Schema to shape the answer into, instead of a saved schema's name. */
  output_schema_inline?: JsonObject;
  knowledge?: { top_k?: number; document_ids?: string[] };
  attachments?: Attachment[];
};

/** `schemas/agent.ResumeRequest` — addressed by conversation + thread, not by run. */
export type ResumeRequestBody = {
  product: string;
  module?: string;
  conversation_id: string;
  thread_id: string;
  principal?: Principal;
  resume_payload?: JsonObject;
  message?: string;
  output_schema?: string;
  output_schema_inline?: JsonObject;
  capabilities?: string[];
  knowledge?: { top_k?: number; document_ids?: string[] };
};

/** `domain/results.InvokeStatus` — a finished run reports `completed`, never `ok`. */
export type InvokeStatus = (typeof INVOKE_STATUSES)[number];

/** What a `result` frame may report: a stopped stream ends with `stopped`. */
export type RunStatus = InvokeStatus | "stopped";

/** `domain/message.MessageStatus` — `stopped` when a reply was cut short. */
export type MessageStatus = "completed" | "stopped";

/** `domain/message.MessageRole` — who authored a turn. */
export type MessageRole = "user" | "assistant" | "tool" | "system";

/** `domain/citation_check.CitationCheck` — what the post-stream citation check found. */
export type CitationCheck = {
  /**
   * `true` when a marker maps to a provided source, `false` when grounding was required
   * and none does, `null` when it was not required and nothing was cited.
   */
  grounded: boolean | null;
  required: boolean;
  /** How many distinct provided sources the answer cites. */
  kept: number;
  /** Each removed marker, as `[text]`, in order of appearance. */
  dropped: string[];
  renumbered: boolean;
};

/** `domain/results.Interrupt` — why a run paused, and how to release it. */
export type Interrupt = {
  kind?: string;
  question?: string;
  options?: string[];
  tool?: string | null;
  approval_url?: string | null;
  /**
   * The single-use approval token, which is what `approvals.get`/`approve` take.
   *
   * It was only ever reachable by string-parsing it back out of `approval_url`, so every
   * programmatic approver had to re-implement that parse. The URL stays for the callers
   * that render a link.
   */
  token?: string | null;
  expires_at?: string | null;
  fields?: JsonObject[];
} & JsonObject;

export type Citation = { document_id?: string; filename?: string; page?: number } & JsonObject;

/**
 * `domain/structured_io.ShapingStatus` — what structured output did to the answer.
 *
 * `output` is present exactly on `applied` and `repaired`. The other three are why it is
 * absent, and they are not interchangeable: `none` means the run named no schema,
 * `failed` means no conforming object could be produced (still a 200 with a recorded run,
 * carrying `RunError`), and `draft_not_applied` means the published config ran while the
 * pending draft is what configures the schema.
 */
export type ShapingStatus = (typeof SHAPING_STATUSES)[number];

/** Which config a turn executed; `published` is the one that carries a version. */
export type ConfigSource = (typeof CONFIG_SOURCES)[number];

/** `schemas/agent_runtime_manifest.RuntimeToolEntry.source` — where a bound tool came from. */
export type ToolSource = (typeof TOOL_SOURCES)[number];

/**
 * `schemas/run_error.RunError` — a recoverable failure inside a 200 response.
 *
 * Distinct from the `{ error: {...} }` envelope an `AppError` renders: that one replaces
 * the response, this one rides along with an answer the agent did give.
 */
export type RunError = { code: string; message: string };

/** `schemas/agent.InvokeResponse`, also the shape of `/resume` and the `result` frame. */
export type RunResult<Output = JsonObject> = {
  status: RunStatus;
  module: string;
  plugin: string | null;
  message: string | null;
  output: Output | null;
  interrupt: Interrupt | null;
  reasons: string[] | null;
  citations: Citation[] | null;
  principal_id: string | null;
  conversation_id: string | null;
  thread_id: string | null;
  /**
   * This turn's run row, which is what `agent.runs.get` and the trace surfaces take.
   *
   * Without it a caller could only find the run it had just made by searching, so the
   * field is the difference between correlating a turn and guessing at one.
   */
  run_id: string | null;
  version_number: number | null;
  config_source: ConfigSource | null;
  output_schema_name: string | null;
  shaping_status: ShapingStatus;
  error: RunError | null;
  /**
   * Set on a streamed answer's `result` frame when the citation check ran; the frame's
   * `message` and `citations` are then the corrected ones.
   */
  citation_check?: CitationCheck | null;
};

/**
 * `schemas/message.MessageOut` — one turn of a conversation's active branch.
 *
 * `sibling_ids` lists every alternative at this turn's place, itself included and oldest
 * first; pass one of them to `conversations.switch` to show that branch.
 */
export type ConversationMessage = {
  id: string;
  conversation_id: string;
  thread_id: string | null;
  agent_id: string | null;
  parent_message_id: string | null;
  role: MessageRole;
  status: MessageStatus;
  content: string;
  tokens: number | null;
  citations: Citation[] | null;
  output: JsonObject | null;
  citation_check: CitationCheck | null;
  sibling_ids: string[];
  sibling_index: number;
  sibling_count: number;
  livemode: boolean;
  created_at: string;
};

/**
 * `schemas/message.ForkOut` — what a regenerate or an edit asks to run next.
 *
 * Send `message` unchanged as a run's message with `conversation_id`; the run answers it
 * on the new branch without recording the question twice.
 */
export type ForkResult = {
  conversation_id: string;
  message: string;
  user_message_id: string;
  messages: ConversationMessage[];
};

/** `schemas/message.BranchOut` — the conversation's active branch after a switch. */
export type BranchResult = { conversation_id: string; messages: ConversationMessage[] };

/** `schemas/stream_stop.StreamStopOut` — the stop was accepted for this run. */
export type StopResult = { run_id: string; stopping: boolean };

/**
 * `POST /v1/agent/steer` accepted the message: the running reply answers it before it
 * ends. A reply that cannot take it is refused with 409 `no_run` (send it as a normal
 * message) or `approval_pending` (answer the card first), and 429 past five waiting.
 */
export type SteerResult = { queued: boolean };

/** One skill Niru refused in `skills.niruSync()`, with Niru's own reason. */
export type NiruSyncRefusal = { id: string; name: string; reason: string };

/**
 * `POST /v1/skills/niru-sync` — what one sync with Niru did.
 *
 * `synced` counts published skills now in line with Niru, `removed` the Niru copies deleted
 * in this run, `pending` the changes not made because Niru was unreachable. A skill response
 * carries `niru: { state, reason, name }` with its own sync state.
 */
export type NiruSyncResult = {
  synced: number;
  removed: number;
  refused: NiruSyncRefusal[];
  pending: number;
};

/**
 * `schemas/module.ModuleOut` — one entry of the MODULE catalog.
 *
 * `key` is the value that goes in an agent's `enabled_modules`; the rest is what a picker
 * renders. Never assignable to `enabled_tools` — the two namespaces were one column until
 * they were split, and the overlap silently stripped every built-in tool from any agent
 * pinned to a module.
 */
export type ModuleInfo = {
  id: string;
  product_id: string;
  key: string;
  name: string;
  description: string | null;
  plugin: string;
  stage2: boolean;
  model_alias: string | null;
  enabled: boolean;
  is_system: boolean;
  prompt_fragment: string | null;
  tool_keys: string[];
  created_at: string;
};

/**
 * `schemas/tools.ToolInfoOut` — one entry of the TOOL catalog.
 *
 * `key` is the value that goes in an agent's `enabled_tools`, or in a subagent's `tools`.
 * `examples` is empty for a tool that supplies none — every user-defined tool, and any
 * plugin that offers none.
 */
export type ToolInfo = {
  key: string;
  name: string;
  description: string;
  category: string;
  source: string;
  examples: string[];
};

/** `schemas/agent_runtime_manifest.RuntimeToolEntry` — one tool a release binds. */
export type RuntimeToolEntry = {
  key: string;
  name: string;
  source: ToolSource;
  active: boolean;
  tested: boolean;
  pinned_version: number | null;
  source_agent_id: string | null;
};

/**
 * `schemas/agent_runtime_manifest.AgentRuntimeManifestOut`.
 *
 * What a draft or published release actually resolves to, which is the only place the two
 * capability namespaces appear side by side: `modules` holds MODULE keys and
 * `requested_tools`/`resolved_tools` hold TOOL keys. `missing_tools` is what was asked for
 * and could not be bound, and is why `publishable` is false.
 */
export type RuntimeManifest = {
  source: ConfigSource;
  model_profile_id: string | null;
  allowed_models: string[];
  modules: string[];
  requested_tools: string[];
  resolved_tools: RuntimeToolEntry[];
  missing_tools: string[];
  skills: string[];
  subagents: string[];
  tables: string[];
  mcp_servers: string[];
  explicit_tool_grants: boolean;
  publishable: boolean;
};

/**
 * The two capability namespaces an agent carries, read back as a pair.
 *
 * Separate keys rather than one list, because they are separate vocabularies: `modules`
 * governs stage-1 routing and `tools` governs stage-2 assembly.
 */
export type AgentCapabilities = { modules: string[]; tools: string[] };

export type ManifestField = {
  name: string;
  type: string;
  description?: string;
  required: boolean;
  repeated: boolean;
  enum_values: string[];
  fields: ManifestField[];
};

export type ManifestSchema = {
  name: string;
  description?: string;
  fields: ManifestField[];
  json_schema?: JsonObject | null;
};

export type ManifestColumn = { name: string; type: string; required: boolean };
export type ManifestTable = { id: string; name: string; columns: ManifestColumn[] };
export type ManifestSubagent = { id: string; name: string; description?: string | null };
export type ManifestToolArg = { name: string; description?: string; required: boolean };
export type ManifestTool = {
  key: string;
  name: string;
  description?: string;
  args: ManifestToolArg[];
};

export type ManifestAgent = {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  /** Absent on an older API, which only ever served shared agents. */
  isolation_mode?: IsolationMode;
  output_schemas: ManifestSchema[];
  default_output_schema: string | null;
  tables: ManifestTable[];
  subagents: ManifestSubagent[];
  enabled_tools: string[];
};

/** `schemas/sdk_manifest.SdkManifest` — the whole input to `hiro generate`. */
export type Manifest = {
  version: number;
  tenant_id: string;
  /** The workspace's product slug — every run request must declare it. */
  product: string;
  livemode: boolean;
  agents: ManifestAgent[];
  tools: ManifestTool[];
};
