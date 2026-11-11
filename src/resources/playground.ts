/**
 * Playground turns for an agent that runs in your own code (a connected agent).
 *
 * The console queues a message for a connected agent; the agent's own code polls `next()`,
 * runs the message, and posts its reply with `answer()`.
 */

import type { JsonObject } from "../types";
import { post, segment, type Call } from "./base";

const TURNS = "/playground-runs";

export type PlaygroundAnswer = {
  reply?: string;
  error?: string;
  traceId?: string;
  runId?: string;
  latencyMs?: number;
  totalTokens?: number;
  costUsd?: number;
  toolCalls?: number;
};

export function createPlayground(call: Call, base: string) {
  const turns = `${base}${TURNS}`;
  return {
    /**
     * Claim the oldest waiting message, or `undefined` when nothing is waiting. The turn
     * carries `turn_id`, `message`, `messages` (the conversation so far), `conversation_id`,
     * `trace_id`, `traceparent` and `answer_by`. Poll about once a second, run the agent under
     * `traceparent`, then call `answer`.
     */
    next: <T = JsonObject | undefined>() => call<T>(`${turns}/next`),
    /**
     * Answer a claimed turn with exactly one of `reply` or `error`. A turn already answered or
     * expired is refused with `409 playground_turn_settled`.
     */
    answer: <T = JsonObject>(turnId: string, answer: PlaygroundAnswer) =>
      call<T>(
        `${turns}/${segment(turnId)}/answer`,
        post({
          ...(answer.reply === undefined ? {} : { reply: answer.reply }),
          ...(answer.error === undefined ? {} : { error: answer.error }),
          ...(answer.traceId === undefined ? {} : { trace_id: answer.traceId }),
          ...(answer.runId === undefined ? {} : { run_id: answer.runId }),
          ...(answer.latencyMs === undefined ? {} : { latency_ms: answer.latencyMs }),
          ...(answer.totalTokens === undefined ? {} : { total_tokens: answer.totalTokens }),
          ...(answer.costUsd === undefined ? {} : { cost_usd: answer.costUsd }),
          ...(answer.toolCalls === undefined ? {} : { tool_calls: answer.toolCalls }),
        })
      ),
  };
}
