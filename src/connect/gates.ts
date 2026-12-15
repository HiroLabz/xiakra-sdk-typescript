/**
 * Gates applied in this process: guardrail verdicts, tool-call decisions and tool wrappers.
 *
 * `ConnectedAgent.gate(tool)` returns a tool that asks `guardToolCall` before each call and,
 * when refused, returns a refusal the model can read instead of running. It wraps plain
 * functions (sync or async), Vercel AI SDK tools (their `execute`) and LangChain.js tools
 * (their `invoke`). Mirrors `hiro_ai.connect._gates`.
 */

import { isLangChainTool, isToolRecord, isVercelTool } from "./tools";

export type GuardDecision = "allow" | "flag" | "block" | "redact";
export type GuardStage = "input" | "output" | "tool_result";
export type ToolDecisionKind = "allow" | "deny" | "approved" | "rejected" | "expired" | "timeout" | "skipped";
export type OnRefuse = "return" | "throw";
export type ToolArguments = Record<string, unknown>;

/** A guardrail verdict on one piece of text. */
export class GuardResult {
  constructor(
    readonly decision: GuardDecision,
    readonly reasons: string[],
    readonly redactedText: string | null = null,
    /** True when Xiakra could not be reached and the fail mode decided. */
    readonly skipped = false
  ) {}

  /** False only for `block`; `flag` and `redact` let the text through. */
  get allowed(): boolean {
    return this.decision !== "block";
  }

  /** The text to use: the redacted version when there is one. */
  text(original: string): string {
    return this.redactedText ?? original;
  }
}

/** Whether one tool call may run. */
export class ToolDecision {
  constructor(
    readonly allowed: boolean,
    readonly decision: ToolDecisionKind,
    readonly reason: string | null = null,
    readonly approvalId: string | null = null
  ) {}

  /** What a refused tool returns to the model: `Tool call refused: <reason>`. */
  get refusal(): string {
    return `Tool call refused: ${this.reason || this.decision}`;
  }
}

/** Thrown by a gated tool built with `onRefuse: "throw"`. */
export class ToolCallRefusedError extends Error {
  constructor(
    readonly tool: string,
    readonly decision: ToolDecision
  ) {
    super(`${tool}: ${decision.refusal}`);
    this.name = "ToolCallRefusedError";
  }
}

export type Guard = (name: string, args: ToolArguments) => Promise<ToolDecision>;

/** Python's `fnmatch.fnmatchcase`: `*`, `?`, `[seq]` and `[!seq]`, case-sensitive, whole string. */
export function globMatch(name: string, pattern: string): boolean {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern.charAt(i);
    if (char === "*") source += "[\\s\\S]*";
    else if (char === "?") source += "[\\s\\S]";
    else if (char === "[") {
      let end = i + 1;
      if (pattern[end] === "!") end += 1;
      if (pattern[end] === "]") end += 1;
      while (end < pattern.length && pattern[end] !== "]") end += 1;
      if (end >= pattern.length) {
        source += "\\[";
        continue;
      }
      let body = pattern.slice(i + 1, end).replace(/\\/g, "\\\\");
      if (body.startsWith("!")) body = `^${body.slice(1)}`;
      else if (body.startsWith("^")) body = `\\${body}`;
      source += `[${body}]`;
      i = end;
    } else source += char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`).test(name);
  } catch {
    return name === pattern;
  }
}

function isPlainObject(value: unknown): value is ToolArguments {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The arguments a call is checked with: one object argument as itself, else `{ args: [...] }`. */
export function callArguments(args: readonly unknown[]): ToolArguments {
  if (args.length === 0) return {};
  if (args.length === 1 && isPlainObject(args[0])) return args[0];
  return { args: [...args] };
}

/** The arguments of a LangChain `invoke` input: a tool call's `args`, an object, or `{ input }`. */
function langChainArguments(input: unknown): ToolArguments {
  if (isPlainObject(input)) {
    if (input.type === "tool_call" && isPlainObject(input.args)) return input.args;
    return input;
  }
  return input === undefined ? {} : { input };
}

function refused(name: string, decision: ToolDecision, onRefuse: OnRefuse): string {
  if (onRefuse === "throw") throw new ToolCallRefusedError(name, decision);
  return decision.refusal;
}

type AnyFunction = (...args: never[]) => unknown;

export function gateFunction<F extends AnyFunction>(
  fn: F,
  name: string,
  guard: Guard,
  onRefuse: OnRefuse
): (...args: Parameters<F>) => Promise<Awaited<ReturnType<F>> | string> {
  const gated = async (...args: Parameters<F>): Promise<Awaited<ReturnType<F>> | string> => {
    const decision = await guard(name, callArguments(args));
    if (!decision.allowed) return refused(name, decision, onRefuse);
    return (await fn(...args)) as Awaited<ReturnType<F>>;
  };
  Object.defineProperty(gated, "name", { value: fn.name || name });
  return gated;
}

function gateVercel<T extends Record<string, unknown>>(tool: T, name: string, guard: Guard, onRefuse: OnRefuse): T {
  const execute = tool.execute as ((input: unknown, options?: unknown) => unknown) | undefined;
  if (typeof execute !== "function") {
    throw new TypeError(`Cannot gate ${name}: it has no execute function, so it never runs in this process.`);
  }
  return {
    ...tool,
    execute: async (input: unknown, options?: unknown): Promise<unknown> => {
      const decision = await guard(name, isPlainObject(input) ? input : callArguments([input]));
      if (!decision.allowed) return refused(name, decision, onRefuse);
      return execute.call(tool, input, options);
    },
  };
}

function gateLangChain<T extends { name: string }>(tool: T, guard: Guard, onRefuse: OnRefuse): T {
  const invoke = (tool as unknown as { invoke: (input: unknown, config?: unknown) => unknown }).invoke;
  const gated = Object.create(tool) as T & { invoke: (input: unknown, config?: unknown) => Promise<unknown> };
  gated.invoke = async (input: unknown, config?: unknown): Promise<unknown> => {
    const decision = await guard(tool.name, langChainArguments(input));
    if (!decision.allowed) return refused(tool.name, decision, onRefuse);
    return invoke.call(tool, input, config);
  };
  return gated;
}

export type GateOptions = {
  /** `return` (default) hands the model `Tool call refused: <reason>`; `throw` throws `ToolCallRefusedError`. */
  onRefuse?: OnRefuse;
  /** The name rules match: required for a Vercel tool or an anonymous function. */
  name?: string;
};

/** `tool` with the guard in front of every call; throws `TypeError` for shapes it cannot gate. */
export function gateTool<T>(tool: T, guard: Guard, options: GateOptions = {}): T {
  const onRefuse = options.onRefuse ?? "return";
  if (typeof tool === "function") {
    const name = options.name || tool.name;
    if (!name) throw new TypeError("Cannot gate an anonymous function: pass { name }.");
    return gateFunction(tool as AnyFunction, name, guard, onRefuse) as T;
  }
  if (isLangChainTool(tool)) return gateLangChain(tool, guard, onRefuse);
  if (isVercelTool(tool)) {
    if (!options.name) throw new TypeError("A Vercel AI SDK tool has no name of its own: pass { name }, or gate the record of tools.");
    return gateVercel(tool as Record<string, unknown>, options.name, guard, onRefuse) as T;
  }
  if (isToolRecord(tool) && Object.values(tool).every(isVercelTool)) {
    return Object.fromEntries(
      Object.entries(tool).map(([name, item]) => [name, gateVercel(item as Record<string, unknown>, name, guard, onRefuse)])
    ) as T;
  }
  throw new TypeError("Cannot gate this tool. Gate the function before making it a tool.");
}
