/**
 * Every literal the SDK depends on, in one place.
 *
 * Paths are grouped by plane: the control plane addresses an agent by id in the
 * URL, the run plane posts to fixed endpoints. Both are exported so the emitter
 * and the runtime cannot drift apart.
 */

export const API_KEY_ENV = "HIRO_API_KEY";
export const API_BASE_ENV = "HIRO_API_BASE";
export const PRODUCT_ENV = "HIRO_PRODUCT";
export const DEFAULT_PRODUCT = "hiro-console";

/**
 * The published version, and the only place it is written.
 *
 * `package.json` cannot be imported from a module that ships to a browser bundle, so
 * the number lives here and `runtime.test.ts` fails the build if the two ever disagree.
 */
export const SDK_VERSION = "0.1.0";
export const SDK_LANGUAGE = "js";
export const SDK_PRODUCT = "xiakra-sdk-typescript";

export const REQUEST_TIMEOUT_MS = 60_000;
/** A stream is idle when nothing arrives for this long — not when it has run this long. */
export const STREAM_IDLE_TIMEOUT_MS = 60_000;
export const MAX_RETRIES = 3;
export const RETRY_BASE_DELAY_MS = 250;
export const MAX_RETRY_DELAY_MS = 20_000;
export const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);

export const AUTH_HEADER = "Authorization";
export const AUTH_SCHEME = "Bearer";
export const CONTENT_TYPE_HEADER = "Content-Type";
export const ACCEPT_HEADER = "Accept";
export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const RETRY_AFTER_HEADER = "retry-after";
/**
 * Which agent a request runs as, for the paths whose body cannot say so.
 *
 * `api/deps.AGENT_SELECTOR_HEADER`, honoured on the run plane plus `/v1/wand/generate`
 * and `/v1/documents/extract` — the two charged single-call surfaces that used to run,
 * configure and bill the API key's DEFAULT agent whatever handle the caller held. It
 * takes the agent's id, is authorization-checked against the key exactly as the body
 * selector is, and is ignored off that allowlist, so an agent handle may stamp it on
 * every call it makes.
 */
export const AGENT_SELECTOR_HEADER = "X-Hiro-Agent-Id";
export const USER_AGENT_HEADER = "User-Agent";
export const CLIENT_LANG_HEADER = "X-Hiro-Lang";
export const CLIENT_VERSION_HEADER = "X-Hiro-Package-Version";
export const CLIENT_RUNTIME_HEADER = "X-Hiro-Runtime";
export const JSON_CONTENT_TYPE = "application/json";
export const SSE_CONTENT_TYPE = "text/event-stream";

/**
 * The header the API stamps every response with, and the spelling a proxy may use instead.
 *
 * Read in order and case-insensitively: it is the one string support can look a failed
 * call up by, and an older API that sends neither must degrade to `undefined`.
 */
export const REQUEST_ID_HEADERS = ["x-request-id", "request-id"] as const;

/** `core/errors.ConcurrencyLimitError` repeats its `Retry-After` under this details key. */
export const RETRY_AFTER_DETAIL = "retry_after_seconds";

export const RUNTIME_NODE = "node";
export const RUNTIME_BROWSER = "browser";
export const RUNTIME_UNKNOWN = "unknown";

export const HTTP_GET = "GET";
export const HTTP_POST = "POST";
export const HTTP_PATCH = "PATCH";
export const HTTP_PUT = "PUT";
export const HTTP_DELETE = "DELETE";
export const HTTP_HEAD = "HEAD";
export const REPLAYABLE_METHODS: ReadonlySet<string> = new Set([HTTP_GET, HTTP_HEAD]);

export const TRANSPORT_ERROR_CODE = "transport_error";
export const TIMEOUT_ERROR_CODE = "timeout";
/** A cancellation, not a failure: the caller's own signal fired. */
export const ABORT_ERROR_CODE = "request_cancelled";
export const TRANSPORT_ERROR_STATUS = 0;
export const QUERY_SEPARATOR = "?";
export const LIMIT_PARAM = "limit";
export const OFFSET_PARAM = "offset";

export const WEBHOOK_TOLERANCE_S = 300;
export const SIGNATURE_PREFIX = "sha256=";

/** Web Crypto's HMAC-SHA256 vocabulary, plus the hex encoding of its digest. */
export const HMAC_ALGORITHM = "HMAC";
export const HMAC_HASH = "SHA-256";
export const HMAC_KEY_USAGES: KeyUsage[] = ["sign"];
export const RAW_KEY_FORMAT = "raw" as const;
export const HEX_RADIX = 16;
export const HEX_PAD_WIDTH = 2;
export const SIGNATURE_HEADER = "x-hiro-signature";
export const TIMESTAMP_HEADER = "x-hiro-timestamp";
export const SIGNED_PAYLOAD_SEPARATOR = ".";

export const SECRET_KEY_PREFIXES = ["hiro_sk_", "hiro_test_"] as const;

/**
 * What an agent id looks like, so a slug can be told apart from one.
 *
 * Deliberately blind to version and variant: the API parses an id with a plain `UUID()`
 * and accepts whatever it mints, so pinning v4 here would refuse an id the server was
 * happy with the day it started issuing another version.
 */
export const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** `domain/results.InvokeStatus` and `domain/conversation.Channel`, verbatim. */
export const INVOKE_STATUSES = ["completed", "needs_input", "blocked"] as const;
export const CHANNELS = ["web_widget", "email", "sms", "api"] as const;

/** `domain/isolation.IsolationMode` — whether an agent partitions data per end user. */
export const ISOLATION_MODES = ["shared", "isolated"] as const;
export const ISOLATED_MODE = "isolated";

export const NO_CONTENT_STATUS = 204;

export const INVOKE_PATH = "/v1/agent/invoke";
export const STREAM_PATH = "/v1/agent/stream";
export const RESUME_PATH = "/v1/agent/resume";
export const STEER_PATH = "/v1/agent/steer";
export const WAND_PATH = "/v1/wand/generate";
export const AGENTS_PATH = "/v1/agents";
export const MANIFEST_PATH = "/v1/sdk/manifest";
export const EXTRACT_PATH = "/v1/documents/extract";

/** Workspace-level collections: addressed on their own, not under an agent id. */
export const SKILLS_PATH = "/v1/skills";
export const TOOLS_PATH = "/v1/tools";
export const ALERTS_PATH = "/v1/alerts";
export const APPROVALS_PATH = "/v1/approvals";
export const INSTANCES_PATH = "/v1/instances";
export const DOCUMENTS_PATH = "/v1/documents";
export const CONVERSATIONS_PATH = "/v1/conversations";
export const FEEDBACK_PATH = "/v1/feedback";
export const COMMENTS_PATH = "/v1/comments";
export const OBSERVABILITY_RUNS_PATH = "/v1/observability/runs";
export const RUNS_EXPORT_PATH = `${OBSERVABILITY_RUNS_PATH}/export`;
export const RUNS_IMPORT_PATH = `${OBSERVABILITY_RUNS_PATH}:import`;
export const GUARDRAIL_CHECK_PATH = "/v1/guardrails/check";
export const MEMORY_SEARCH_PATH = "/v1/memory/search";
export const INGEST_PATH = "/v1/ingest";

/** Workspace-scoped configuration, and the root the two capability catalogs hang off. */
export const TENANT_PATH = "/v1/tenant";

/** `domain/structured_io.ShapingStatus` — what structured output did to the answer. */
export const SHAPING_STATUSES = ["none", "applied", "repaired", "failed", "draft_not_applied"] as const;

/** `schemas/agent.InvokeResponse.config_source` — which config the turn executed. */
export const CONFIG_SOURCES = ["published", "draft"] as const;

/** `schemas/agent_runtime_manifest.RuntimeToolEntry.source` — where a bound tool came from. */
export const TOOL_SOURCES = ["platform", "custom", "agent", "mcp", "table"] as const;

/**
 * An explicit grant of every tool in the catalog (`ai_core/tools.ALL_TOOLS_KEY`).
 *
 * Distinct from an empty `enabled_tools`, which also resolves to every tool but says so
 * by omission; only the explicit form survives a catalog the agent has not seen yet.
 */
export const ALL_TOOLS_KEY = "*";

/**
 * Grant this agent no tools at all (`services/agent_capability_keys.NO_TOOLS_KEY`).
 *
 * Valid ONLY as the sole entry: mixed with a real key it is refused with a 422, because
 * "no tools, plus this one" is not a coherent allow-list. It exists because an empty list
 * already means "every tool", leaving no other way to say "explicitly zero".
 */
export const NO_TOOLS_KEY = "__hiro_no_tools__";

/** `schemas/workflow_tools` — the prefix that names a workflow ability family. */
export const ABILITY_KEY_PREFIX = "ability:";

/**
 * The two capability fields on an agent record, which must never be crossed.
 *
 * `enabled_modules` holds MODULE keys and governs stage-1 routing; `enabled_tools` holds
 * TOOL names and governs stage-2 assembly. They were one column until the 2026-07-21
 * split, and the overlap silently stripped every built-in tool from any agent pinned to
 * a module.
 */
export const ENABLED_MODULES_FIELD = "enabled_modules";
export const ENABLED_TOOLS_FIELD = "enabled_tools";

export const DEFAULT_SEARCH_LIMIT = 10;

/**
 * The form-field names on the three multipart routes.
 *
 * `documents`, the agent's `documents`, and `documents/extract` declare
 * `UploadFile`/`Form(...)` parameters rather than a request model, so these are the
 * only names the API reads there.
 */
export const FILE_FIELD = "file";
export const UPLOAD_URL_FIELD = "url";
export const END_USER_FIELD = "end_user";
export const OUTPUT_SCHEMA_FIELD = "output_schema";
export const INSTRUCTIONS_FIELD = "instructions";
export const DEFAULT_UPLOAD_FILENAME = "upload.txt";

/**
 * What an untyped upload is declared as.
 *
 * The API refuses a document whose mime it does not recognise, and a `Blob` built
 * from a string carries no type at all — which reaches the parser as
 * `application/octet-stream` and fails every ingest with "Unsupported document mime
 * type". So text is declared as text unless the caller says otherwise.
 */
export const DEFAULT_UPLOAD_MIME = "text/plain";

/**
 * `schemas/approval.ApprovalSubmission.decision`, verbatim.
 *
 * The API's negative decision is `deny`; `reject` is only the internal LangGraph
 * mapping and is rejected at the edge with a 422.
 */
export const APPROVE_DECISION = "approve";
export const DENY_DECISION = "deny";

/**
 * The non-streaming routes the SDK stamps with an `Idempotency-Key` and retries.
 *
 * Each answers a repeat of the same key and body with the stored result and answers 409
 * while the first request is still running, so re-sending after a failure in transit
 * cannot run or bill twice. These are `/v1/agent/invoke`, `/v1/agent/resume`,
 * `/v1/documents/extract` and `POST /v1/agents/{id}/workflow/execute` (the last is
 * matched by {@link WORKFLOW_EXECUTE_PATTERN} because the agent id is in the path).
 *
 * The API reads the header on two more routes the SDK never stamps or retries:
 * `/v1/agent/stream` (a repeat streams back only the stored `status`, terminal and
 * `done` frames, and a stream is a single attempt here, so the SDK forwards a key the
 * caller passes and nothing more) and `/v1/chat/completions` (no SDK method; the SDK
 * does not wrap it). Everywhere else the header is discarded, so treating a stamped key
 * as licence to replay any other write would re-run it — a row insert or a wand call
 * the API never deduplicated.
 */
export const IDEMPOTENT_PATHS: ReadonlySet<string> = new Set([
  INVOKE_PATH,
  RESUME_PATH,
  EXTRACT_PATH,
]);
export const WORKFLOW_EXECUTE_PATTERN = /^\/v1\/agents\/[^/]+\/workflow\/execute$/;

/**
 * The run body field that, set to `false`, asks the API to keep nothing.
 *
 * The API refuses an `Idempotency-Key` beside it (422): its replay store would keep the
 * reply, which is the one thing such a run asked not to keep.
 */
export const STORE_FIELD = "store";

export const SSE_EVENT_DELIMITER = "\n\n";
export const SSE_LINE_DELIMITER = "\n";
export const SSE_CARRIAGE_RETURN = "\r";
export const SSE_CRLF = "\r\n";
export const SSE_EVENT_FIELD = "event:";
export const SSE_DATA_FIELD = "data:";
export const SSE_COMMENT_PREFIX = ":";
export const SSE_DONE_EVENT = "done";
export const SSE_DEFAULT_EVENT = "message";

export const DEFAULT_PRINCIPAL_KIND = "user";
export const DEFAULT_MEMORY_KIND = "fact";

export const GENERATED_CLIENT_PATH = "src/hiro.generated.ts";
export const SDK_PACKAGE_NAME = "@hiro-ai/sdk";

export const SHARED_FACTORY = "createAgent";
export const ISOLATED_FACTORY = "createIsolatedAgent";
export const CLIENT_FACTORY = "createClient";
export const CLIENT_BINDING = "client";
export const ROOT_BINDING = "hiro";

/** Every top-level name the emitted module defines or imports, so a slug cannot shadow one. */
export const GENERATED_MODULE_NAMES: readonly string[] = [
  CLIENT_BINDING,
  CLIENT_FACTORY,
  ISOLATED_FACTORY,
  ROOT_BINDING,
  SHARED_FACTORY,
];
