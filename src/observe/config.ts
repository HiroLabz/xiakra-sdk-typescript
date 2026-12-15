/**
 * Where observe sends spans and with which key.
 *
 * Each value comes from the explicit option, then the environment, then a `.env` file in
 * the process working directory. Only the two names below are read from that file, and
 * nothing read from it is ever written back into `process.env`. Mirrors
 * `hiro_ai.observe._config` in the Python SDK.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configuredBaseUrl, requireBaseUrl } from "../base-url";
import { API_BASE_ENV, AUTH_HEADER, AUTH_SCHEME } from "../constants";

export const OBSERVE_KEY_ENV = "HIRO_OBSERVE_KEY";
export const OBSERVE_DISABLED_ENV = "HIRO_OBSERVE_DISABLED";
export const OTLP_TRACES_PATH = "/v1/otlp/v1/traces";
export const OTLP_ATTACHMENTS_PATH = "/v1/otlp/v1/attachments";
export const SCOPE_NAME = "@hiro-ai/sdk/observe";
export const DEFAULT_TRACE_NAME = "hiro.trace";
export const DEFAULT_STEP_NAME = "step";
export const HIRO_TRACE_ATTR = "hiro.trace";
export const CAPTURE_CONTENT_ATTR = "hiro.capture_content";
export const ATTR_TAGS = "hiro.tags";
export const ATTR_METADATA = "hiro.metadata";
export const ATTR_ENVIRONMENT = "hiro.environment";
export const ATTR_FLOW = "hiro.flow";
export const ATTR_COST_USD = "hiro.cost_usd";
export const ATTR_SPAN_KIND = "openinference.span.kind";
export const ATTR_INPUT = "input.value";
export const ATTR_OUTPUT = "output.value";
export const ATTR_CONFIG_VERSION = "xiakra.config_version";
export const ATTR_SESSION_ID = "session.id";
export const ATTR_USER_ID = "user.id";
export const ENV_FILE_NAME = ".env";
export const MAX_ATTACHMENT_BYTES = 5_000_000;

const TRUE_VALUES: ReadonlySet<string> = new Set(["1", "true", "yes", "on"]);
const ENV_FILE_NAMES: ReadonlySet<string> = new Set([OBSERVE_KEY_ENV, API_BASE_ENV]);
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export const MISSING_KEY_WARNING = (folder: string): string =>
  `@hiro-ai/sdk/observe is off: ${OBSERVE_KEY_ENV} is not set in the environment or in ` +
  `${ENV_FILE_NAME} in ${folder}. Run \`hiro-wizard\` or set it from the connected agent's ` +
  "API & keys page.";
export const PLAIN_HTTP_WARNING = (host: string): string =>
  `@hiro-ai/sdk/observe is sending traces to ${host} over plain http, so the key would be ` +
  "sent unencrypted. Use an https:// API base.";
export const UNSUPPORTED_BASE_WARNING =
  "@hiro-ai/sdk/observe is off: the API base is not an http:// or https:// URL with a host. " +
  `Check ${API_BASE_ENV} or the baseUrl option.`;

/** Called with an attribute's key and value; returns the value to send, `undefined` or `null` to drop it. */
export type AnonymizerHook = (key: string, value: unknown) => unknown;

/** What leaves the process scrubbed: named fields, then a hook over every attribute. */
export type AnonymizerRules = { fields: ReadonlySet<string>; hook?: AnonymizerHook };

export type ObserveSettings = {
  apiKey: string;
  endpoint: string;
  attachmentsEndpoint: string;
  serviceName?: string;
  captureContent: boolean;
  headers: Record<string, string>;
};

export class UnsupportedBaseUrlError extends Error {
  constructor() {
    super(UNSUPPORTED_BASE_WARNING);
    this.name = "UnsupportedBaseUrlError";
  }
}

export function hasRules(rules: AnonymizerRules | undefined): rules is AnonymizerRules {
  return rules !== undefined && (rules.fields.size > 0 || rules.hook !== undefined);
}

/** Whether `HIRO_OBSERVE_DISABLED` holds a true value. */
export function disabledByEnvironment(env: NodeJS.ProcessEnv): boolean {
  return TRUE_VALUES.has((env[OBSERVE_DISABLED_ENV] ?? "").trim().toLowerCase());
}

function unquote(value: string): string {
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const end = value.indexOf(quote, 1);
    return end > 0 ? value.slice(1, end) : value.slice(1);
  }
  const comment = value.indexOf(" #");
  return (comment >= 0 ? value.slice(0, comment) : value).trim();
}

/** `HIRO_OBSERVE_KEY` and `HIRO_API_BASE` from a dotenv file; `{}` if unreadable. */
export function readEnvFile(path: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch {
    return {};
  }
  const found: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice("export ".length).trimStart();
    const at = line.indexOf("=");
    const name = at < 0 ? "" : line.slice(0, at).trim();
    if (ENV_FILE_NAMES.has(name)) found[name] = unquote(line.slice(at + 1).trim());
  }
  return found;
}

/** Throws for a base that is not http(s) with a host; returns a warning for plain http to a remote host. */
export function checkBaseUrl(base: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    throw new UnsupportedBaseUrlError();
  }
  const secure = parsed.protocol === "https:";
  if ((!secure && parsed.protocol !== "http:") || !parsed.hostname) throw new UnsupportedBaseUrlError();
  if (!secure && !LOCAL_HOSTS.has(parsed.hostname)) return PLAIN_HTTP_WARNING(parsed.hostname);
  return undefined;
}

export type SettingsInput = {
  apiKey?: string;
  baseUrl?: string;
  serviceName?: string;
  captureContent: boolean;
  env: NodeJS.ProcessEnv;
  folder: string;
};

/** Settings to export with, or `undefined` when no key is configured. */
export function resolveSettings(input: SettingsInput): {
  settings: ObserveSettings;
  warning?: string;
} | undefined {
  let fromFile: Record<string, string> | undefined;
  const fileValue = (name: string): string | undefined => {
    fromFile ??= readEnvFile(join(input.folder, ENV_FILE_NAME));
    return fromFile[name];
  };
  const key = configuredBaseUrl(input.apiKey, input.env[OBSERVE_KEY_ENV], fileValue(OBSERVE_KEY_ENV));
  if (key === undefined) return undefined;
  const base = requireBaseUrl(input.baseUrl, input.env[API_BASE_ENV], fileValue(API_BASE_ENV));
  const warning = checkBaseUrl(base);
  const root = base.replace(/\/+$/, "");
  return {
    warning,
    settings: {
      apiKey: key,
      endpoint: `${root}${OTLP_TRACES_PATH}`,
      attachmentsEndpoint: `${root}${OTLP_ATTACHMENTS_PATH}`,
      serviceName: input.serviceName,
      captureContent: input.captureContent,
      headers: { [AUTH_HEADER]: `${AUTH_SCHEME} ${key}` },
    },
  };
}
