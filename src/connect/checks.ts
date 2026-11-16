/**
 * The gates a connected agent applies in this process: guardrail checks, tool-call approvals
 * and managed-tool calls.
 *
 * When Xiakra cannot answer, the environment's fail mode decides: guardrails fail open by
 * default, approvals fail closed. Nothing here rejects; every failure becomes a verdict, a
 * decision or a string the model can read.
 */

import { HTTP_GET, HTTP_POST } from "../constants";
import { warn } from "../observe/log";
import type { ConnectedAgent } from "./agent";
import { globMatch, GuardResult, ToolDecision, type GuardDecision, type GuardStage, type ToolArguments } from "./gates";
import { describeError, errorField, scalar, segment } from "./http";

export const APPROVAL_POLL_SECONDS = 2;
const PREFIX = "@hiro-ai/sdk/connect";
const GUARD_DECISIONS: ReadonlySet<string> = new Set(["allow", "flag", "block", "redact"]);

export const notServedRefusal = (key: string): string =>
  `Tool call refused: ${key} is not served to this environment.`;

function field(body: unknown, name: string): unknown {
  return body !== null && typeof body === "object" ? (body as Record<string, unknown>)[name] : undefined;
}

function optionalString(value: unknown): string | null {
  return scalar(value) || null;
}

export class Checks {
  constructor(private readonly agent: ConnectedAgent) {}

  async guardrail(stage: GuardStage, text: string): Promise<GuardResult> {
    const agent = this.agent;
    agent.enforce("guardrails");
    if (!agent.guardrailsConfigured) return new GuardResult("allow", []);
    let body: unknown;
    try {
      body = (
        await agent.http.ok(HTTP_POST, `${agent.path}/guardrails/check`, {
          json: { stage, text, capture_content: agent.captureContent },
        })
      ).body;
    } catch (error) {
      warn(`${PREFIX}: Xiakra guardrail check failed: ${describeError(error)}`);
      const closed = agent.failMode("guardrails") === "closed";
      return new GuardResult(closed ? "block" : "allow", ["Xiakra could not check this text."], null, true);
    }
    const decision = scalar(field(body, "decision")) ?? "allow";
    const reasons = field(body, "reasons");
    return new GuardResult(
      (GUARD_DECISIONS.has(decision) ? decision : "allow") as GuardDecision,
      Array.isArray(reasons) ? reasons.map((reason) => scalar(reason) ?? JSON.stringify(reason)) : [],
      optionalString(field(body, "redacted_text"))
    );
  }

  private needsCheck(name: string): boolean {
    return this.agent.approvalRules.some((rule) => globMatch(name, rule.tool_pattern));
  }

  async toolCall(name: string, args: ToolArguments, timeoutSeconds: number | undefined): Promise<ToolDecision> {
    const agent = this.agent;
    agent.enforce("approvals");
    if (!this.needsCheck(name)) return new ToolDecision(true, "allow");
    let body: unknown;
    try {
      body = (
        await agent.http.ok(HTTP_POST, `${agent.path}/tool-calls/check`, {
          json: { tool_name: name, arguments: args ?? {}, capture_content: agent.captureContent },
        })
      ).body;
    } catch (error) {
      warn(`${PREFIX}: Xiakra tool-call check failed: ${describeError(error)}`);
      if (agent.failMode("approvals") === "open") {
        return new ToolDecision(true, "skipped", "Xiakra could not be reached.");
      }
      return new ToolDecision(false, "deny", "Xiakra could not be reached to approve it.");
    }
    const decision = field(body, "decision");
    if (decision === "allow") return new ToolDecision(true, "allow");
    if (decision === "deny") {
      return new ToolDecision(false, "deny", optionalString(field(body, "reason")) ?? "A policy rule blocks it.");
    }
    const approvalId = optionalString(field(body, "approval_id"));
    if (approvalId === null) return new ToolDecision(false, "deny", "Xiakra held the call without an approval to wait for.");
    return this.waitFor(approvalId, timeoutSeconds ?? agent.approvalTimeoutSeconds);
  }

  private async waitFor(approvalId: string, timeoutSeconds: number): Promise<ToolDecision> {
    const agent = this.agent;
    const deadline = Date.now() + Math.max(0, timeoutSeconds) * 1000;
    const path = `${agent.path}/approvals/${segment(approvalId)}`;
    for (;;) {
      let status: unknown = "pending";
      try {
        status = field((await agent.http.ok(HTTP_GET, path)).body, "status");
      } catch {
        status = "pending"; // keep waiting until the deadline
      }
      if (status === "approved") return new ToolDecision(true, "approved", null, approvalId);
      if (status === "denied") return new ToolDecision(false, "rejected", "A person rejected it.", approvalId);
      if (status === "expired") return new ToolDecision(false, "expired", "The approval expired.", approvalId);
      const left = deadline - Date.now();
      if (left <= 0) return new ToolDecision(false, "timeout", "No one approved it in time.", approvalId);
      await agent.sleep(Math.min(APPROVAL_POLL_SECONDS * 1000, left));
    }
  }

  async invokeManaged(key: string, args: ToolArguments): Promise<string> {
    const agent = this.agent;
    if (!agent.tools.some((tool) => tool.key === key)) return notServedRefusal(key);
    const decision = await this.toolCall(key, args, undefined);
    if (!decision.allowed) return decision.refusal;
    let reply;
    try {
      reply = await agent.http.send(HTTP_POST, `${agent.path}/tools/${segment(key)}/invoke`, {
        json: { arguments: args, approval_id: decision.approvalId },
      });
    } catch (error) {
      return `Tool call failed: ${describeError(error)}`;
    }
    if (reply.status >= 300) {
      return `Tool call failed: ${errorField(reply.body, "message") ?? `HTTP ${reply.status}`}`;
    }
    const output = field(reply.body, "output");
    if (output === undefined || output === null) return "";
    return typeof output === "string" ? output : JSON.stringify(output);
  }
}
