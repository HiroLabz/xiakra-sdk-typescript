/**
 * `ConnectedAgent`: an agent in your code, managed in Xiakra Studio (ADR-0046).
 *
 * The agent pulls `GET /v1/connected/{agentId}/config` once at start, then every `pollSeconds`
 * on an unref'd timer with the last ETag. That covers the instructions, the managed tools, the
 * guardrail config and the approval rules. When Xiakra is unreachable, the agent keeps the
 * version it has, then the disk cache, then the instructions passed in code (`source` says
 * which).
 *
 * Gates run in this process; see `./checks`. The SDK reports which gates this process actually
 * applies, so Studio never shows a gate as enforced when it is not. Mirrors
 * `hiro_ai.connect._agent`.
 */

import { HTTP_GET, HTTP_PUT, SDK_VERSION } from "../constants";
import { info, warn } from "../observe/log";
import { runtime } from "../observe/state";
import {
  cachePath,
  gateFields,
  readCache,
  stringVariables,
  writeCache,
  type ApprovalRule,
  type CachedConfig,
  type FailMode,
} from "./cache";
import { Checks } from "./checks";
import {
  gateTool,
  type GateOptions,
  type GuardResult,
  type ToolArguments,
  type ToolDecision,
} from "./gates";
import { ConnectHttpError, describeError, errorField, segment, Transport, type Fetch } from "./http";
import { ManagedTool } from "./managed";
import { describeAll, MAX_TOOLS, payload, validName } from "./tools";

export const PREFIX = "@hiro-ai/sdk/connect";
export const SDK_LANGUAGE_NAME = "typescript";
export const MAX_BACKOFF_SECONDS = 300;
export const NO_PUBLISHED_CONFIG = "no_published_config";
export const FALLBACK_WARNING =
  `${PREFIX}: Xiakra has no published instructions for this environment yet; using the ` +
  "fallback instructions passed to connect().";
const NOT_MODIFIED = 304;
const NOT_FOUND = 404;

export type Source = "live" | "cache" | "fallback";
export type Gate = "guardrails" | "approvals";
export type Sleep = (ms: number) => Promise<void>;

export type ConnectedAgentOptions = {
  agentId: string;
  apiKey: string;
  baseUrl: string;
  fallbackInstructions: string;
  pollSeconds: number;
  cacheDir: string;
  fetch?: Fetch;
  captureContent?: boolean;
  startPolling?: boolean;
  sleep?: Sleep;
};

const realSleep: Sleep = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms) as { unref?: () => void };
    timer.unref?.();
  });

export class ConnectedAgent {
  readonly agentId: string;
  /** Per-agent path segment, already escaped. */
  readonly path: string;
  readonly http: Transport;
  readonly sleep: Sleep;
  private readonly fallback: string;
  private readonly pollMs: number;
  private readonly cacheFile: string;
  private readonly explicitCapture: boolean | undefined;
  private readonly reports: boolean;
  private readonly checks: Checks;
  private readonly enforcing = new Set<Gate>();
  private readonly frameworks = new Set<string>();
  private current: CachedConfig | undefined;
  private currentSource: Source = "fallback";
  private timer: { unref?: () => void } | undefined;
  private closed = false;
  private reportedKey: string | undefined;
  private inflightKey: string | undefined;
  /** What observe reads as each span starts (`xiakra.config_version`). */
  readonly versionSource = (): number | null => this.version;

  /** Use `connect()`; this constructor does no I/O. */
  constructor(options: ConnectedAgentOptions) {
    this.agentId = options.agentId;
    this.path = `/v1/connected/${segment(options.agentId)}`;
    this.http = new Transport(options.baseUrl, options.apiKey, options.fetch ?? globalThis.fetch.bind(globalThis));
    this.sleep = options.sleep ?? realSleep;
    this.fallback = options.fallbackInstructions;
    this.pollMs = Math.max(1, options.pollSeconds) * 1000;
    this.cacheFile = cachePath(options.cacheDir, options.agentId);
    this.explicitCapture = options.captureContent;
    this.reports = options.startPolling ?? true;
    this.checks = new Checks(this);
  }

  /** Read the cache, pull once, then start polling. Never rejects on network errors. */
  async start(): Promise<this> {
    const cached = await readCache(this.cacheFile, this.agentId);
    if (cached !== undefined) {
      this.current = cached;
      this.currentSource = "cache";
    }
    await this.safeRefresh();
    if (this.currentSource === "fallback") warn(FALLBACK_WARNING);
    if (this.reports) {
      this.schedule(this.pollMs);
      this.reportSoon();
    }
    return this;
  }

  /** The served instructions, or the fallback passed in code. */
  get instructions(): string {
    return this.current?.instructions ?? this.fallback;
  }

  get variables(): Record<string, string> {
    return { ...(this.current?.variables ?? {}) };
  }

  /** The published version in use, or `null` on the fallback. */
  get version(): number | null {
    return this.current?.version ?? null;
  }

  /** `live` (from Xiakra), `cache` (from disk) or `fallback` (from code). */
  get source(): Source {
    return this.currentSource;
  }

  /** Whether text and arguments may reach Xiakra: `connect()`'s setting, else observe's, else true. */
  get captureContent(): boolean {
    if (this.explicitCapture !== undefined) return this.explicitCapture;
    return runtime.settings?.captureContent ?? true;
  }

  /** The Xiakra-managed tools this environment is served, callable from code. */
  get tools(): ManagedTool[] {
    const invoke = (key: string, args: ToolArguments): Promise<string> => this.checks.invokeManaged(key, args);
    return (this.current?.tools ?? []).map((entry) => new ManagedTool(invoke, entry));
  }

  get guardrailsConfigured(): boolean {
    return this.current !== undefined && this.current.guardrails !== null;
  }

  get approvalRules(): ApprovalRule[] {
    return (this.current?.approval_rules ?? []).map((rule) => ({ ...rule }));
  }

  /** Studio's approval wait, in seconds. */
  get approvalTimeoutSeconds(): number {
    return this.current?.approval_timeout_seconds ?? 600;
  }

  failMode(gate: Gate): FailMode {
    return this.current?.fail_modes[gate] ?? (gate === "approvals" ? "closed" : "open");
  }

  /** Pull now. Resolves true when the served version changed. Rejects on network and HTTP errors. */
  async refresh(): Promise<boolean> {
    const etag = this.current?.etag;
    const reply = await this.http.send(HTTP_GET, `${this.path}/config`, {
      headers: etag ? { "If-None-Match": etag } : undefined,
    });
    if (reply.status === NOT_MODIFIED && this.current !== undefined) {
      this.currentSource = "live";
      return false;
    }
    if (reply.status === NOT_FOUND && errorField(reply.body, "code") === NO_PUBLISHED_CONFIG) return false;
    if (reply.status !== 200) {
      throw new ConnectHttpError(reply.status, errorField(reply.body, "code"), errorField(reply.body, "message"));
    }
    const body = reply.body;
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new TypeError("Malformed config");
    const raw = body as Record<string, unknown>;
    const version = Number(raw.version);
    if (!Number.isInteger(version) || typeof raw.instructions !== "string") throw new TypeError("Malformed config");
    const fresh: CachedConfig = {
      agent_id: this.agentId,
      version,
      etag: reply.headers.get("etag") ?? "",
      instructions: raw.instructions,
      variables: stringVariables(raw.variables) ?? {},
      fetched_at: new Date().toISOString(),
      ...gateFields(raw),
    };
    const changed = this.current === undefined || this.current.version !== fresh.version;
    this.current = fresh;
    this.currentSource = "live";
    await writeCache(this.cacheFile, fresh);
    if (changed) info(`${PREFIX}: Xiakra instructions version ${fresh.version} is now in use.`);
    return changed;
  }

  private async safeRefresh(): Promise<boolean> {
    try {
      return await this.refresh();
    } catch (error) {
      warn(`${PREFIX}: could not reach Xiakra for instructions: ${describeError(error)}`);
      return false;
    }
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    const timer = setTimeout(() => void this.poll(delayMs), delayMs) as { unref?: () => void };
    timer.unref?.();
    this.timer = timer;
  }

  private async poll(lastDelayMs: number): Promise<void> {
    let next = this.pollMs;
    try {
      await this.refresh();
    } catch {
      const jitter = 0.8 + Math.random() * 0.4;
      next = Math.min(MAX_BACKOFF_SECONDS * 1000, lastDelayMs * 2 * jitter);
    }
    this.schedule(next);
  }

  /**
   * Report the tools your code defines, so Studio shows them. Schemas only, never arguments.
   *
   * Takes an array of tools or a record keyed by name (the Vercel AI SDK's `tools`). Resolves
   * how many were reported, or 0 when Xiakra could not be reached. Never rejects.
   */
  async registerTools(tools: unknown, options: { framework?: string } = {}): Promise<number> {
    let specs = describeAll(tools, options);
    const unnamed = specs.filter((spec) => !validName(spec.name));
    if (unnamed.length > 0) {
      warn(`${PREFIX}: not reporting tools whose names contain whitespace: ${unnamed.map((s) => s.name).join(", ")}`);
      specs = specs.filter((spec) => validName(spec.name));
    }
    if (specs.length > MAX_TOOLS) {
      warn(`${PREFIX}: reporting the first ${MAX_TOOLS} of ${specs.length} tools; Xiakra accepts at most ${MAX_TOOLS}.`);
      specs = specs.slice(0, MAX_TOOLS);
    }
    for (const spec of specs) if (spec.framework) this.frameworks.add(spec.framework);
    try {
      await this.http.ok(HTTP_PUT, `${this.path}/code-tools`, { json: { tools: specs.map(payload) } });
    } catch (error) {
      warn(`${PREFIX}: could not report tools to Xiakra: ${describeError(error)}`);
      return 0;
    }
    this.reportSoon();
    return specs.length;
  }

  /** Mark a gate as applied by this process, and report it when that is new. */
  enforce(gate: Gate): void {
    if (this.enforcing.has(gate)) return;
    this.enforcing.add(gate);
    this.reportSoon();
  }

  /** Judge a user message before the model sees it. Never rejects. */
  checkInput(text: string): Promise<GuardResult> {
    return this.checks.guardrail("input", text);
  }

  /** Judge the model's reply before your user sees it. Never rejects. */
  checkOutput(text: string): Promise<GuardResult> {
    return this.checks.guardrail("output", text);
  }

  /** Judge a tool's output before it goes back to the model. Never rejects. */
  checkToolResult(text: string): Promise<GuardResult> {
    return this.checks.guardrail("tool_result", text);
  }

  /**
   * Whether one call may run. Waits while a person decides, up to the timeout.
   *
   * A call no rule names is allowed without a network call. A held call is refused when the
   * approval is rejected, expires or the wait times out (Studio's approval timeout, or
   * `timeoutSeconds`). Never rejects.
   */
  guardToolCall(name: string, args: ToolArguments = {}, options: { timeoutSeconds?: number } = {}): Promise<ToolDecision> {
    return this.checks.toolCall(name, args, options.timeoutSeconds);
  }

  /**
   * `tool` with approvals in front of every call: a function (sync or async; the gated one is
   * always async), a Vercel AI SDK tool or record of tools, or a LangChain.js tool.
   */
  gate<A extends unknown[], R>(
    tool: (...args: A) => R,
    options?: GateOptions
  ): (...args: A) => Promise<Awaited<R> | string>;
  gate<T extends object>(tool: T, options?: GateOptions): T;
  gate(tool: unknown, options: GateOptions = {}): unknown {
    const gated = gateTool(tool, (name, args) => this.guardToolCall(name, args), options);
    this.enforce("approvals");
    return gated;
  }

  /** One served managed tool, by key or name; throws when this environment is not served it. */
  tool(key: string): ManagedTool {
    const found = this.tools.find((managed) => managed.key === key || managed.name === key);
    if (found === undefined) throw new Error(`${key} is not served to this environment.`);
    return found;
  }

  /**
   * Tell Xiakra which gates and frameworks this process applies. Resolves false on failure; never rejects.
   * Reports go one at a time, each with the state at send time, so an older one never lands last.
   */
  reportInstance(): Promise<boolean> {
    const next = this.reportChain.then(() => this.sendReport());
    this.reportChain = next.then(() => undefined);
    return next;
  }

  private async sendReport(): Promise<boolean> {
    const key = this.stateKey();
    const [enforcedGates, frameworks] = JSON.parse(key) as [string[], string[]];
    try {
      await this.http.ok(HTTP_PUT, `${this.path}/instance`, {
        json: {
          sdk_language: SDK_LANGUAGE_NAME,
          sdk_version: SDK_VERSION.slice(0, 32),
          frameworks,
          enforced_gates: enforcedGates,
        },
      });
    } catch {
      return false;
    }
    this.reportedKey = key;
    return true;
  }

  private reportChain: Promise<void> = Promise.resolve();

  private stateKey(): string {
    return JSON.stringify([[...this.enforcing].sort(), [...this.frameworks].sort()]);
  }

  /** Send the instance report in the background when it changed. */
  private reportSoon(): void {
    if (!this.reports || this.closed) return;
    const key = this.stateKey();
    if (key === this.reportedKey || key === this.inflightKey) return;
    this.inflightKey = key;
    void this.reportInstance().finally(() => {
      if (this.inflightKey === key) this.inflightKey = undefined;
    });
  }

  /** Stop polling and stop stamping spans with this agent's version. */
  close(): void {
    this.closed = true;
    if (this.timer !== undefined) clearTimeout(this.timer as Parameters<typeof clearTimeout>[0]);
    this.timer = undefined;
    if (runtime.configVersion === this.versionSource) runtime.configVersion = undefined;
  }
}
