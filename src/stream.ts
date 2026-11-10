/**
 * SSE to `AsyncIterable`, so a caller writes `for await` rather than callbacks.
 *
 * The server names its events (`event: token`), separates frames with CRLF, and
 * interleaves `: ping` comments to hold the connection open. Line endings are
 * normalised and comments dropped per the SSE spec, and the buffer survives chunk
 * boundaries — a JSON payload cut in half, or a CRLF split between two chunks, are
 * the two ways a naive reader breaks.
 */

import { deadline, whenAborted, type Deadline } from "./abort";
import {
  ACCEPT_HEADER,
  HTTP_POST,
  SSE_CARRIAGE_RETURN,
  SSE_COMMENT_PREFIX,
  SSE_CONTENT_TYPE,
  SSE_CRLF,
  SSE_DATA_FIELD,
  SSE_DEFAULT_EVENT,
  SSE_EVENT_DELIMITER,
  SSE_EVENT_FIELD,
  SSE_LINE_DELIMITER,
  STREAM_IDLE_TIMEOUT_MS,
} from "./constants";
import { errorFromHttpResponse } from "./errors";
import {
  authHeaders,
  mergeHeaders,
  requestUrl,
  sendRequest,
  type ClientConfig,
  type RequestOptions,
} from "./http";
import { versionHeaders } from "./runtime";
import type { Interrupt, JsonObject, RunResult } from "./types";

export type StatusFrame = {
  status: string;
  conversation_id: string | null;
  thread_id: string | null;
  principal_id: string | null;
  /** The run this stream drives; what `stream.stop()` and `agent.stopStream()` address. */
  run_id?: string;
};

export type ToolFrame = {
  id: string;
  name: string;
  title: string;
  phase: string;
  status: string | null;
  parent_id: string | null;
  duration_ms: number | null;
};

/** The agent's working process, never its reasoning: a measured model step's label
 *  and latency, matching `domain/stream.StreamFrame.thinking` field for field. */
export type ThinkingFrame = {
  id: string;
  label: string;
  duration_ms: number;
  parent_id: string | null;
};

/** An incremental delta of the model's reasoning text; `id` groups the deltas of one
 *  reasoning block. Sent to console sessions only. */
export type ReasoningFrame = { id: string; text: string };

/** Up to three follow-up messages the user might send next, once after `result`. */
export type SuggestionsFrame = { items: string[] };

/** One named SSE frame from `domain/stream.StreamFrame`. */
export type StreamEvent<Output = JsonObject> =
  | { event: "status"; data: StatusFrame }
  | { event: "token"; data: { text: string } }
  | { event: "thinking"; data: ThinkingFrame }
  | { event: "tool"; data: ToolFrame }
  | { event: "reasoning"; data: ReasoningFrame }
  | { event: "suggestions"; data: SuggestionsFrame }
  | { event: "needs_input"; data: { question: string; interrupt: Interrupt | null } }
  | { event: "result"; data: RunResult<Output> }
  | { event: "error"; data: { code: string; message: string } }
  | { event: "done"; data: JsonObject };

const LEADING_SPACE = /^ /;

function afterField(line: string, field: string): string {
  return line.slice(field.length).replace(LEADING_SPACE, "");
}

function parseFrame<Output>(raw: string): StreamEvent<Output> | undefined {
  let name = SSE_DEFAULT_EVENT;
  const payload: string[] = [];
  for (const line of raw.split(SSE_LINE_DELIMITER)) {
    if (line === "" || line.startsWith(SSE_COMMENT_PREFIX)) continue;
    if (line.startsWith(SSE_EVENT_FIELD)) name = afterField(line, SSE_EVENT_FIELD);
    else if (line.startsWith(SSE_DATA_FIELD)) payload.push(afterField(line, SSE_DATA_FIELD));
  }
  if (payload.length === 0) return undefined;
  return {
    event: name,
    data: JSON.parse(payload.join(SSE_LINE_DELIMITER)) as never,
  } as StreamEvent<Output>;
}

function drain<Output>(buffer: string): StreamEvent<Output>[] {
  return buffer
    .split(SSE_EVENT_DELIMITER)
    .map((raw) => parseFrame<Output>(raw))
    .filter((frame): frame is StreamEvent<Output> => frame !== undefined);
}

/**
 * Accumulates raw stream text and releases whole frames.
 *
 * A chunk may end mid-frame, mid-JSON, or between the CR and LF of a frame
 * separator. The last case is the subtle one: normalising line endings per chunk
 * turns a trailing `\r` and the next chunk's leading `\n` into two newlines, which
 * manufactures a frame boundary and loses the `event:` name that preceded it. So a
 * buffer ending in CR is held back until the next chunk resolves it.
 */
export class SseDecoder<Output = JsonObject> {
  private buffer = "";

  /** The frames completed by this chunk, if any. */
  feed(chunk: string): StreamEvent<Output>[] {
    this.buffer += chunk;
    if (this.buffer.endsWith(SSE_CARRIAGE_RETURN)) return [];
    this.buffer = this.buffer
      .split(SSE_CRLF)
      .join(SSE_LINE_DELIMITER)
      .split(SSE_CARRIAGE_RETURN)
      .join(SSE_LINE_DELIMITER);
    const boundary = this.buffer.lastIndexOf(SSE_EVENT_DELIMITER);
    if (boundary === -1) return [];
    const complete = this.buffer.slice(0, boundary);
    this.buffer = this.buffer.slice(boundary + SSE_EVENT_DELIMITER.length);
    return drain<Output>(complete);
  }

  /** Whatever a stream that ended without a final blank line still holds. */
  flush(): StreamEvent<Output>[] {
    const remainder = this.buffer;
    this.buffer = "";
    return remainder.trim() === "" ? [] : drain<Output>(remainder);
  }
}

async function streamBody(
  path: string,
  body: unknown,
  config: ClientConfig,
  clock: Deadline,
  extra: Record<string, string>
): Promise<NonNullable<Response["body"]>> {
  const doFetch = config.fetch ?? globalThis.fetch;
  const response = await sendRequest(
    doFetch,
    requestUrl(config, path),
    {
      method: HTTP_POST,
      headers: mergeHeaders(
        versionHeaders(),
        authHeaders(config, SSE_CONTENT_TYPE),
        { [ACCEPT_HEADER]: SSE_CONTENT_TYPE },
        extra
      ),
      body: JSON.stringify(body),
    },
    clock
  );

  if (response.ok && response.body !== null) return response.body;
  const text = await response.text().catch(() => "");
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    parsed = text;
  }
  throw errorFromHttpResponse(response, parsed);
}

/**
 * The read loop, separated so `reader.cancel()` runs whatever ends the iteration.
 *
 * A consumer that `break`s out unwinds this generator through `yield*`, so the reader
 * is released on an early exit exactly as it is on a stalled one.
 */
async function* readFrames<Output>(
  body: NonNullable<Response["body"]>,
  clock: Deadline
): AsyncGenerator<StreamEvent<Output>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const frames = new SseDecoder<Output>();
  const stalled = whenAborted(clock);

  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stalled]);
      if (done) break;
      clock.touch();
      yield* frames.feed(decoder.decode(value, { stream: true }));
    }
    yield* frames.flush();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/**
 * The API's SSE stream as an `AsyncIterable`, under an idle timeout.
 *
 * The timeout measures the gap between frames rather than the whole run: an agent may
 * legitimately stream for minutes, so elapsed time says nothing about whether the
 * connection is still alive, while a silent gap does. The server's `: ping` comments
 * count as liveness. `options.signal` cancels the stream outright. `headers` are sent
 * as given (the caller's `Idempotency-Key`); a stream is one attempt and is never
 * retried or stamped with a key of its own.
 */
export async function* streamEvents<Output = JsonObject>(
  path: string,
  body: unknown,
  config: ClientConfig,
  options: RequestOptions = {},
  headers: Record<string, string> = {}
): AsyncGenerator<StreamEvent<Output>> {
  const idle = options.timeoutMs ?? config.streamIdleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  const clock = deadline(idle, options.signal);
  try {
    yield* readFrames<Output>(await streamBody(path, body, config, clock, headers), clock);
  } finally {
    clock.release();
  }
}
