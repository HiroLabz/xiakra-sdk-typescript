/**
 * Run text through a workspace's guardrail policies without an agent, for apps that call a
 * model themselves. Decision 31 offers it to external apps with a workspace key.
 */

import { GUARDRAIL_CHECK_PATH } from "../constants";
import type { JsonObject } from "../types";
import { post, type Call } from "./base";

/** Where in a run the text sits: the request, a tool result, or the reply. */
export type GuardrailStage = "input" | "tool_result" | "output";

export type GuardrailCheckOptions = {
  stage?: GuardrailStage;
  /** Run one policy only; without it, the policies shared across the workspace run. */
  policyId?: string;
};

export function createGuardrails(call: Call) {
  return {
    /** The decision per rule for `text`, and the redacted text when a rule redacts. */
    check: <T = JsonObject>(text: string, options: GuardrailCheckOptions = {}) =>
      call<T>(
        GUARDRAIL_CHECK_PATH,
        post({
          text,
          ...(options.stage === undefined ? {} : { stage: options.stage }),
          ...(options.policyId === undefined ? {} : { policy_id: options.policyId }),
        })
      ),
  };
}
