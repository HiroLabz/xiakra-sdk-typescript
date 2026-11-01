/**
 * Agent tests: conversation tests written as `.agenttest.yaml` source, saved on an agent and
 * run by Hiro, which judges every reply.
 *
 * The typed twin of what `hiro test run | validate` calls. A test is sent and stored as its
 * YAML `source`; the API validates it with the same checker the console uses and hands back
 * the parsed `spec`. Saving, deleting and running need an API key that may manage agents
 * (a run bills agent turns and grading); the reads and `validate` need only the agent.
 *
 * Two ways to run: `run` starts a hosted run that Hiro drives and you poll with `getRun`;
 * `startExternalRun` opens a run you drive against an agent that runs outside Hiro, posting
 * each reply with `answerTurn` until `next` is `null`.
 */

import { LIMIT_PARAM } from "../constants";
import type {
  AgentTest,
  AgentTestDraftRequest,
  AgentTestDrafts,
  AgentTestExternalRun,
  AgentTestOverrule,
  AgentTestPublishCheck,
  AgentTestReviewer,
  AgentTestRun,
  AgentTestRunAll,
  AgentTestRunDetail,
  AgentTestTool,
  AgentTestTurnAnswer,
  AgentTestValidation,
} from "../agent-test-types";
import { post, put, query, remove, segment, type Call, type LimitOptions } from "./base";

/** `trials` overrides the test's `repeat` for this run ("Try once"), capping `must_pass`. */
export type AgentTestRunOptions = { trials?: number };
/** Run every test, or only the tests carrying `tag`. */
export type AgentTestRunAllOptions = { tag?: string };

export function createAgentTests(call: Call, base: string) {
  const tests = `${base}/agent-tests`;
  const one = (testId: string) => `${tests}/${segment(testId)}`;
  const run = (runId: string) => `${base}/agent-test-runs/${segment(runId)}`;
  return {
    /** The agent's tests, each with its newest run. */
    list: <T = AgentTest[]>() => call<T>(tests),
    /** Save a new test; an invalid source is a 422 `agent_test_invalid` listing its `errors`. */
    create: <T = AgentTest>(source: string) => call<T>(tests, post({ source })),
    get: <T = AgentTest>(testId: string) => call<T>(one(testId)),
    /** Replace a test's source; validated like a new test. */
    update: <T = AgentTest>(testId: string, source: string) =>
      call<T>(one(testId), put({ source })),
    /** Delete a test and all of its runs. */
    delete: (testId: string) => call<void>(one(testId), remove()),
    /** Check a source without saving it: every problem, and the spec it would become. */
    validate: <T = AgentTestValidation>(source: string) =>
      call<T>(`${tests}:validate`, post({ source })),
    /** Start a hosted run (202); poll `getRun` until its status is no longer queued or running. */
    run: <T = AgentTestRun>(testId: string, options: AgentTestRunOptions = {}) =>
      call<T>(
        `${one(testId)}/runs`,
        post(options.trials === undefined ? undefined : { trials: options.trials })
      ),
    /** Start one hosted run of every test, or of every test tagged `tag`. */
    runAll: <T = AgentTestRunAll>(options: AgentTestRunAllOptions = {}) =>
      call<T>(`${tests}:run-all`, post({ tag: options.tag ?? null })),
    /** A test's runs, newest first (the API's default page is 10). */
    runs: <T = AgentTestRun[]>(testId: string, options: LimitOptions = {}) =>
      call<T>(`${one(testId)}/runs${query({ [LIMIT_PARAM]: options.limit })}`),
    /** One run with every trial's conversation, tool steps, checks and findings. */
    getRun: <T = AgentTestRunDetail>(runId: string) => call<T>(run(runId)),
    /**
     * Open a run you drive against an agent outside Hiro; Hiro never calls the agent.
     * Send `next.message` (or the whole `next.messages`) to it and post the reply with
     * `answerTurn`.
     */
    startExternalRun: <T = AgentTestExternalRun>(testId: string) =>
      call<T>(`${one(testId)}/runs:external`, post()),
    /**
     * The agent's reply to the turn an external run is waiting on; answers the next turn.
     * A reply for any other turn is 409 `agent_test_turn_mismatch` and records nothing.
     */
    answerTurn: <T = AgentTestExternalRun>(runId: string, answer: AgentTestTurnAnswer) =>
      call<T>(`${run(runId)}/turns`, post(answer)),
    /**
     * Draft tests from a description, one of the agent's real chats, or as suggestions.
     * Nothing is saved; every drafted `source` is valid and ready for `create`.
     */
    draft: <T = AgentTestDrafts>(request: AgentTestDraftRequest) =>
      call<T>(`${tests}:draft`, post(request)),
    /** The tests that must pass before publishing, and where each stands for the draft. */
    publishCheck: <T = AgentTestPublishCheck>() => call<T>(`${tests}:publish-check`),
    /** The tools a test can name; `changes_things` tools are held rather than run in a test. */
    tools: <T = AgentTestTool[]>() => call<T>(`${tests}:tools`),
    /** How many AI checks of the agent's recent runs people overruled. */
    reviewer: <T = AgentTestReviewer>() => call<T>(`${tests}:reviewer`),
    /**
     * Overrule a failed AI check (`right: true`) or undo that (`right: false`). Only
     * `strength: "ai"` checks of a finished run; returns the run re-judged.
     */
    overrule: <T = AgentTestRunDetail>(runId: string, overrule: AgentTestOverrule) =>
      call<T>(`${run(runId)}/checks:overrule`, post(overrule)),
  };
}

export type AgentTests = ReturnType<typeof createAgentTests>;
