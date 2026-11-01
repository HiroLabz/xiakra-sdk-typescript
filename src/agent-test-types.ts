/**
 * Agent test wire shapes, transcribed from `schemas/agent_test` and
 * `schemas/agent_test_quality`.
 *
 * Kept beside `types.ts` rather than in it so that file stays one screenful of the run
 * surface. Ids and timestamps arrive as strings; `spec` is the parsed test, kept open
 * because the test format grows.
 */

import type { JsonObject } from "./types";

/** `domain/agent_test_status.RunStatus` — `queued` and `running` are the unfinished two. */
export type AgentTestRunStatus = "queued" | "running" | "pass" | "flaky" | "fail" | "error";
export type AgentTestTrialStatus = "pass" | "fail" | "error";
export type AgentTestCheckStatus = "pass" | "fail" | "skip";
export type AgentTestSeverity = "high" | "medium" | "low";
export type AgentTestCategory =
  | "loop"
  | "limit"
  | "unsafe_action"
  | "wrong_tool"
  | "made_up"
  | "missing_info"
  | "critic"
  | "error";
/** How a check was judged; only `ai` checks can be overruled. */
export type AgentTestStrength = "exact" | "text" | "trace" | "ai";
/** `external` when `hiro test run` (or `startExternalRun`) drove an agent outside Hiro. */
export type AgentTestRunDriver = "hosted" | "external";

/** `schemas/agent_test.AgentTestIssue` — `path` is like `steps[2].check.used`; `$` is the whole test. */
export type AgentTestIssue = { path: string; message: string; line?: number | null };

/** `schemas/agent_test.AgentTestValidation`. */
export type AgentTestValidation = {
  valid: boolean;
  errors: AgentTestIssue[];
  spec?: JsonObject | null;
};

/** `schemas/agent_test.AgentTestRunOut` — one run, without its trials' details. */
export type AgentTestRun = {
  id: string;
  test_id: string;
  status: AgentTestRunStatus;
  total: number;
  passed: number;
  must_pass: number;
  cost_usd: number;
  tokens: number;
  duration_ms?: number | null;
  error?: string | null;
  created_at: string;
  finished_at?: string | null;
  trial_statuses: AgentTestTrialStatus[];
  driver: AgentTestRunDriver;
  /** The content hash of the agent draft this run tested. */
  draft_hash?: string | null;
};

/** `schemas/agent_test.AgentTestOut` — a saved test with its newest run. */
export type AgentTest = {
  id: string;
  agent_id: string;
  name: string;
  tags: string[];
  source: string;
  spec: JsonObject;
  last_run?: AgentTestRun | null;
  created_at: string;
  updated_at: string;
};

export type AgentTestTurn = { role: "user" | "agent" | "customer_sim"; text: string; chat: number };

/** One tool call the agent made; `faked` says how the test answered it instead of the tool. */
export type AgentTestStep = {
  turn: number;
  tool: string;
  args?: JsonObject | null;
  result_excerpt?: string | null;
  faked?: "mock" | "block" | "error" | null;
};

export type AgentTestCheckResult = {
  step: number;
  kind: string;
  expected?: unknown;
  status: AgentTestCheckStatus;
  reason: string;
  strength: AgentTestStrength;
  /** A person overruled the AI reviewer's fail, so the check counts as a pass. */
  overruled: boolean;
};

export type AgentTestFinding = {
  severity: AgentTestSeverity;
  category: AgentTestCategory;
  title: string;
  detail: string;
};

export type AgentTestTrial = {
  n: number;
  status: AgentTestTrialStatus;
  duration_ms: number;
  tokens: number;
  cost_usd: number;
  error?: string | null;
  turns: AgentTestTurn[];
  steps: AgentTestStep[];
  checks: AgentTestCheckResult[];
  findings: AgentTestFinding[];
};

/** `schemas/agent_test.AgentTestRunDetail` — a run with every trial in full. */
export type AgentTestRunDetail = AgentTestRun & { test_name: string; trials: AgentTestTrial[] };

/** `schemas/agent_test.AgentTestRunAllOut`. */
export type AgentTestRunAll = { runs: AgentTestRun[] };

/**
 * `schemas/agent_test.AgentTestNextTurn` — what to send the external agent next.
 *
 * `messages` is the whole current chat ending with `message`, for agents that keep no
 * history; `conversation_id` is stable for the chat, for agents that do.
 */
export type AgentTestNextTurn = {
  trial: number;
  attempt: number;
  chat: number;
  turn: number;
  message: string;
  messages: { role: "user" | "assistant"; content: string }[];
  conversation_id: string;
};

/** `schemas/agent_test.AgentTestExternalRun` — `next` is `null` once the run ended. */
export type AgentTestExternalRun = { run: AgentTestRun; next?: AgentTestNextTurn | null };

export type AgentTestToolCall = { name: string; arguments?: JsonObject | null };

/**
 * `schemas/agent_test.AgentTestTurnIn` — the agent's answer to one `AgentTestNextTurn`.
 *
 * Echo the turn's `trial`, `attempt` and `turn`. Leave `tool_calls` unset when the agent's
 * calls are not visible: its tool checks are then skipped, never passed. Send `error`
 * instead of `reply` when the agent could not answer.
 */
export type AgentTestTurnAnswer = {
  trial: number;
  attempt: number;
  turn: number;
  reply?: string | null;
  error?: string | null;
  tool_calls?: AgentTestToolCall[] | null;
  tokens?: number;
  cost_usd?: number;
};

/** `schemas/agent_test_quality.AgentTestPublishItem`. */
export type AgentTestPublishItem = {
  test_id: string;
  name: string;
  state: "passed" | "failed" | "running" | "not_run" | "outdated";
  last_run?: AgentTestRun | null;
};

/**
 * `schemas/agent_test_quality.AgentTestPublishCheck` — only `blocked` (a must-pass test ran
 * on the current draft and failed) stops a publish; an unrun test only warns.
 */
export type AgentTestPublishCheck = {
  required: boolean;
  ready: boolean;
  blocked: boolean;
  tests: AgentTestPublishItem[];
};

/** `schemas/agent_test_quality.AgentTestTool` — `changes_things` tools are held in a test run. */
export type AgentTestTool = {
  name: string;
  title: string;
  description: string;
  changes_things: boolean;
};

/** `schemas/agent_test_quality.AgentTestDraftRequest`; `describe` needs a model configured. */
export type AgentTestDraftRequest =
  | { from: "describe"; text: string }
  | { from: "conversation"; conversation_id: string }
  | { from: "suggest" };

export type AgentTestDraft = { source: string; spec: JsonObject; why: string; good: string };

/** `schemas/agent_test_quality.AgentTestDrafts` — `ai_used` is false when no model drafted them. */
export type AgentTestDrafts = { drafts: AgentTestDraft[]; ai_used: boolean };

/**
 * `schemas/agent_test_quality.AgentTestOverrule` — `trial` is the trial's `n`, `check` the
 * index in its `checks`; `right: false` undoes an earlier overrule.
 */
export type AgentTestOverrule = { trial: number; check: number; right: boolean };

/** `schemas/agent_test_quality.AgentTestReviewer` — how often people overruled the AI reviewer. */
export type AgentTestReviewer = { ai_checks: number; overruled: number };
