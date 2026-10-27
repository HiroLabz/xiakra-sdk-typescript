/**
 * Drivers: how `hiro test run` sends one turn to an agent that runs outside Hiro.
 *
 * Hiro hands the CLI each turn (`next`: the message, the whole chat as `messages`, a
 * `conversation_id`) and the driver answers it with what the agent said, in the shape the
 * `/turns` route takes. `tool_calls` stays `null` unless the agent showed its calls, so Hiro
 * skips the test's tool checks rather than passing them.
 *
 * Every driver marks the turn as a test: `traceparent` and `OATP-Test-Run` headers for the
 * HTTP drivers, `HIRO_TEST_RUN` and `HIRO_TEST_CONVERSATION` for a command. The header never
 * makes a call safe by itself; point the drivers at a test deployment.
 */

import {
  DEFAULT_REPLY_FIELD,
  DEFAULT_TURN_TIMEOUT_S,
  DRIVER_COMMAND,
  DRIVER_HTTP,
  DRIVER_OPENAI,
  driverOf,
  secondsOf,
  type TestArgs,
} from "./args";
import type { TestIo } from "./protocol";

export const TEST_RUN_HEADER = "OATP-Test-Run";
export const TRACEPARENT = "traceparent";
export const TEST_RUN_ENV = "HIRO_TEST_RUN";
export const CONVERSATION_ENV = "HIRO_TEST_CONVERSATION";
const CHAT_COMPLETIONS = "/chat/completions";
const EXCERPT_CHARS = 300;
const TRACE_ID_BYTES = 16;
const SPAN_ID_BYTES = 8;

export type NextTurn = {
  trial: number;
  attempt: number;
  chat: number;
  turn: number;
  message: string;
  messages: { role: string; content: string }[];
  conversation_id: string;
};

export type ToolCall = { name: string; arguments: Record<string, unknown> | null };

/** The `/turns` body (without trial/attempt/turn) for one turn. */
export type TurnAnswer =
  | { reply: string; tool_calls: ToolCall[] | null; tokens: number }
  | { error: string };

export type Driver = { answer: (turn: NextTurn, runId: string) => Promise<TurnAnswer> };

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hex(bytes: number): string {
  const values = globalThis.crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

function traceparent(): string {
  return `00-${hex(TRACE_ID_BYTES)}-${hex(SPAN_ID_BYTES)}-01`;
}

function excerpt(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return (text ?? "").slice(0, EXCERPT_CHARS);
}

/** `body` at a dotted path (`data.reply`, `choices.0.text`); `undefined` if absent. */
export function fieldAt(body: unknown, path: string): unknown {
  let value: unknown = body;
  for (const part of path.split(".")) {
    if (isObject(value)) value = value[part];
    else if (Array.isArray(value) && /^\d+$/.test(part)) value = value[Number(part)];
    else return undefined;
  }
  return value;
}

function argumentsOf(raw: unknown): Record<string, unknown> | null {
  if (isObject(raw)) return { ...raw };
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** `[{name, arguments}]` from a list in either OpenAI or plain shape, else `null`. */
export function toolCallsOf(raw: unknown): ToolCall[] | null {
  if (!Array.isArray(raw)) return null;
  const calls: ToolCall[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const fn = isObject(item.function) ? item.function : item;
    if (typeof fn.name === "string" && fn.name !== "") {
      calls.push({ name: fn.name, arguments: argumentsOf(fn.arguments) });
    }
  }
  return calls;
}

function textOf(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (isObject(part) && typeof part.text === "string" ? part.text : "")).join("");
  }
  return null;
}

function tokensOf(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function headersOf(args: TestArgs, io: TestIo): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const header of args.headers) {
    const at = header.indexOf(":");
    headers[header.slice(0, at).trim()] = header.slice(at + 1).trim();
  }
  const keyEnv = args.options["--api-key-env"];
  if (keyEnv) {
    const key = io.environ()[keyEnv] ?? "";
    if (!key) throw new Error(`${keyEnv} is not set; it should hold the agent's API key.`);
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

async function post(
  io: TestIo,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutS: number,
  runId: string
): Promise<{ body: unknown } | { error: string }> {
  try {
    const reply = await io.postJson(url, { ...headers, [TRACEPARENT]: traceparent(), [TEST_RUN_HEADER]: runId }, body, timeoutS);
    if (reply.status < 200 || reply.status >= 300) {
      return { error: `The agent answered HTTP ${reply.status}: ${excerpt(reply.body)}` };
    }
    return { body: reply.body };
  } catch (error) {
    return { error: `Could not reach the agent at ${url}: ${errorMessage(error)}` };
  }
}

function plainBody(turn: NextTurn, runId: string): Json {
  return { message: turn.message, messages: turn.messages, conversation_id: turn.conversation_id, test_run: runId };
}

function plainAnswer(body: unknown, replyField: string, callsField: string | undefined): TurnAnswer {
  const reply = typeof body === "string" ? body : fieldAt(body, replyField);
  if (typeof reply !== "string") {
    return { error: `The agent's answer had no text at '${replyField}': ${excerpt(body)}` };
  }
  return {
    reply,
    tool_calls: callsField ? toolCallsOf(fieldAt(body, callsField)) : null,
    tokens: isObject(body) ? tokensOf(body.tokens) : 0,
  };
}

/** An OpenAI-compatible chat endpoint: the whole chat in, `choices[0]` out. */
export function openAiDriver(args: TestArgs, io: TestIo): Driver {
  const headers = headersOf(args, io);
  const base = (args.options["--url"] ?? "").replace(/\/+$/, "");
  const endpoint = base.endsWith(CHAT_COMPLETIONS) ? base : base + CHAT_COMPLETIONS;
  const model = args.options["--model"];
  const timeout = secondsOf(args, "--turn-timeout", DEFAULT_TURN_TIMEOUT_S);
  return {
    async answer(turn, runId) {
      const body: Json = { messages: turn.messages, ...(model ? { model } : {}) };
      const posted = await post(io, endpoint, headers, body, timeout, runId);
      if ("error" in posted) return posted;
      const message = fieldAt(posted.body, "choices.0.message");
      if (!isObject(message)) {
        return { error: `The agent's answer had no choices[0].message: ${excerpt(posted.body)}` };
      }
      return {
        reply: textOf(message.content) ?? "",
        tool_calls: toolCallsOf(message.tool_calls),
        tokens: tokensOf(fieldAt(posted.body, "usage.total_tokens")),
      };
    },
  };
}

/** Any JSON endpoint: `{message, messages, conversation_id, test_run}` in. */
export function httpDriver(args: TestArgs, io: TestIo): Driver {
  const headers = headersOf(args, io);
  const url = args.options["--url"] ?? "";
  const replyField = args.options["--reply-field"] ?? DEFAULT_REPLY_FIELD;
  const callsField = args.options["--tool-calls-field"];
  const timeout = secondsOf(args, "--turn-timeout", DEFAULT_TURN_TIMEOUT_S);
  return {
    async answer(turn, runId) {
      const posted = await post(io, url, headers, plainBody(turn, runId), timeout, runId);
      if ("error" in posted) return posted;
      return plainAnswer(posted.body, replyField, callsField);
    },
  };
}

/** Split a command line the way a POSIX shell would, without running one. */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let quote: string | null = null;
  let started = false;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] as string;
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && index + 1 < command.length) word += command[++index];
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === "\\" && index + 1 < command.length) {
      word += command[++index];
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) throw new Error(`--command has an unclosed ${quote} quote.`);
  if (started) words.push(word);
  return words;
}

/**
 * A program run once per turn: the turn as JSON on stdin, the answer on stdout. The answer is
 * JSON (`{"reply": ..., "tool_calls": [...]}`) or, failing that, the plain text of stdout. A
 * non-zero exit is the agent failing to answer.
 */
export function commandDriver(args: TestArgs, io: TestIo): Driver {
  const argv = splitCommand(args.options["--command"] ?? "");
  if (argv.length === 0) throw new Error("--command is empty.");
  const timeout = secondsOf(args, "--turn-timeout", DEFAULT_TURN_TIMEOUT_S);
  const replyField = args.options["--reply-field"] ?? DEFAULT_REPLY_FIELD;
  const callsField = args.options["--tool-calls-field"] ?? "tool_calls";
  return {
    async answer(turn, runId) {
      const env = { [TEST_RUN_ENV]: runId, [CONVERSATION_ENV]: turn.conversation_id };
      let result;
      try {
        result = await io.runCommand(argv, JSON.stringify(plainBody(turn, runId)), env, timeout);
      } catch (error) {
        return { error: `Could not run '${argv[0]}': ${errorMessage(error)}` };
      }
      if (result.code !== 0) return { error: `The agent exited with ${result.code}: ${excerpt(result.stderr)}` };
      let body: unknown;
      try {
        body = JSON.parse(result.stdout);
      } catch {
        body = result.stdout.trim();
      }
      return plainAnswer(body, replyField, callsField);
    },
  };
}

/** The driver `--driver` names; throws when its settings are unusable. */
export function buildDriver(args: TestArgs, io: TestIo): Driver {
  const driver = driverOf(args);
  if (driver === DRIVER_OPENAI) return openAiDriver(args, io);
  if (driver === DRIVER_HTTP) return httpDriver(args, io);
  if (driver === DRIVER_COMMAND) return commandDriver(args, io);
  throw new Error(`'${driver}' is not a driver for an agent outside Hiro.`);
}
