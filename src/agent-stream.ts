/**
 * A streamed turn as an object: iterate it for frames, and stop it by its run id.
 *
 * `agent.stream(...)` returns one of these. `for await (const frame of agent.stream(...))`
 * reads it exactly as it read the bare generator it replaced; what it adds is the run id
 * the server announces on the opening `status` frame, and `stop()` to end the run while
 * staying connected. A stopped stream still finishes normally: its last `result` frame
 * carries `status: "stopped"` and the partial answer, then `done`.
 */

import { STEER_PATH, STREAM_PATH } from "./constants";
import { StreamNotStartedError } from "./errors";
import { hiroFetch, type ClientConfig } from "./http";
import { post, segment } from "./resources/base";
import type { StreamEvent } from "./stream";
import type { JsonObject, Principal, RunResult, SteerResult, StopResult } from "./types";

const NOT_STARTED_MESSAGE =
  "This stream has no run id yet. Read at least its first event (the status frame) " +
  "before calling stop().";

/** One streamed turn: an async generator of frames that can be stopped. */
export type AgentStream<Output = JsonObject> = AsyncGenerator<StreamEvent<Output>> & {
  /** The run this stream drives, known once the `status` frame has been read. */
  readonly runId: string | null;
  /**
   * The `result` frame's payload once it has arrived; `status` is `stopped` after a
   * stop, with the partial answer as `message`.
   */
  readonly result: RunResult<Output> | null;
  /**
   * Ask the server to stop this run, and keep reading for its final frames.
   *
   * Rejects with `StreamNotStartedError` before the `status` frame has been read, and
   * with `NotFoundError` once the run has ended.
   */
  stop(): Promise<StopResult>;
};

/** `POST /v1/agent/stream/{runId}/stop` — 202 while running, 404 once it is not. */
export function stopStream(runId: string, config: ClientConfig): Promise<StopResult> {
  return hiroFetch<StopResult>(`${STREAM_PATH}/${segment(runId)}/stop`, post(), config);
}

/** `POST /v1/agent/steer`: add a message to the conversation's running reply without stopping it. */
export function steerRun(
  conversationId: string,
  message: string,
  principal: Principal | undefined,
  config: ClientConfig
): Promise<SteerResult> {
  const body = { conversation_id: conversationId, message, ...(principal ? { principal } : {}) };
  return hiroFetch<SteerResult>(STEER_PATH, post(body), config);
}

/** Wrap a frame source so it remembers its run id and result, and can be stopped. */
export function agentStream<Output = JsonObject>(
  events: AsyncIterable<StreamEvent<Output>>,
  config: ClientConfig
): AgentStream<Output> {
  const state: { runId: string | null; result: RunResult<Output> | null } = {
    runId: null,
    result: null,
  };

  async function* tracked(): AsyncGenerator<StreamEvent<Output>> {
    for await (const event of events) {
      if (event.event === "status" && state.runId === null) {
        const runId = event.data.run_id;
        if (typeof runId === "string" && runId !== "") state.runId = runId;
      } else if (event.event === "result") {
        state.result = event.data;
      }
      yield event;
    }
  }

  const stop = (): Promise<StopResult> =>
    state.runId === null
      ? Promise.reject(new StreamNotStartedError(NOT_STARTED_MESSAGE))
      : stopStream(state.runId, config);

  return Object.defineProperties(tracked(), {
    runId: { get: () => state.runId, enumerable: true },
    result: { get: () => state.result, enumerable: true },
    stop: { value: stop, enumerable: true },
  }) as AgentStream<Output>;
}
