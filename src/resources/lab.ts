/**
 * Measuring and planning: evaluators, datasets, scenarios, plans and the workflow graph.
 *
 * Several routes here answer 200 where the verb suggests 201 or 204 — `evaluate`,
 * `workflow.execute`, `plans.ledger.reset` all return a body — so each returns its
 * payload rather than `void`.
 */

import type { JsonObject } from "../types";
import {
  page,
  patch,
  post,
  put,
  query,
  remove,
  segment,
  type Call,
  type LimitOptions,
  type PageOptions,
} from "./base";
import { LIMIT_PARAM } from "../constants";
import { keyHeaders } from "../http";

export function createEvaluators(call: Call, base: string) {
  const evaluators = `${base}/evaluators`;
  const one = (evaluatorId: string) => `${evaluators}/${segment(evaluatorId)}`;
  return {
    list: <T = JsonObject[]>() => call<T>(evaluators),
    get: <T = JsonObject>(evaluatorId: string) => call<T>(one(evaluatorId)),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(evaluators, post(spec)),
    update: <T = JsonObject>(evaluatorId: string, changes: JsonObject) =>
      call<T>(one(evaluatorId), patch(changes)),
    delete: (evaluatorId: string) => call<void>(one(evaluatorId), remove()),
    /** Score one output now; `spec.output` is the only required field. */
    evaluate: <T = JsonObject>(evaluatorId: string, spec: JsonObject) =>
      call<T>(`${one(evaluatorId)}/evaluate`, post(spec)),
    /** Score a whole dataset; `spec.dataset_id` is required. */
    run: <T = JsonObject>(evaluatorId: string, spec: JsonObject) =>
      call<T>(`${one(evaluatorId)}/run`, post(spec)),
    /** Compare immutable champion and candidate versions over one dataset. */
    shadowRun: <T = JsonObject>(evaluatorId: string, spec: JsonObject) =>
      call<T>(`${one(evaluatorId)}/shadow-run`, post(spec)),
    /** Reproducibility and aggregate evidence for prior dataset and shadow runs. */
    runs: <T = JsonObject[]>(evaluatorId: string, options: LimitOptions = {}) =>
      call<T>(`${one(evaluatorId)}/evaluation-runs${query({ [LIMIT_PARAM]: options.limit })}`),
    summary: <T = JsonObject>(evaluatorId: string) => call<T>(`${one(evaluatorId)}/summary`),
    evaluations: <T = JsonObject[]>(evaluatorId: string, options: LimitOptions = {}) =>
      call<T>(`${one(evaluatorId)}/evaluations${query({ [LIMIT_PARAM]: options.limit })}`),
    /**
     * Every scoring attempt this evaluator made, failures included.
     *
     * Distinct from `evaluations`, which lists only what it successfully scored. An
     * evaluator whose judge credentials were revoked has an empty `evaluations` list and a
     * full `attempts` list — the second is what tells the two apart.
     */
    attempts: <T = JsonObject[]>(evaluatorId: string, options: LimitOptions = {}) =>
      call<T>(`${one(evaluatorId)}/attempts${query({ [LIMIT_PARAM]: options.limit })}`),
    /** Whether this evaluator is working: outcome counts and its failure streak. */
    health: <T = JsonObject>(evaluatorId: string) => call<T>(`${one(evaluatorId)}/health`),
    templates: <T = JsonObject[]>() => call<T>(`${base}/evaluator-templates`),
  };
}

export function createDatasets(call: Call, base: string) {
  const datasets = `${base}/datasets`;
  const one = (datasetId: string) => `${datasets}/${segment(datasetId)}`;
  return {
    list: <T = JsonObject[]>() => call<T>(datasets),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(datasets, post(spec)),
    delete: (datasetId: string) => call<void>(one(datasetId), remove()),
    examples: <T = JsonObject[]>(datasetId: string) => call<T>(`${one(datasetId)}/examples`),
    addExample: <T = JsonObject>(datasetId: string, example: JsonObject) =>
      call<T>(`${one(datasetId)}/examples`, post(example)),
  };
}

export function createScenarios(call: Call, base: string) {
  const scenarios = `${base}/scenarios`;
  return {
    list: <T = JsonObject>() => call<T>(scenarios),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(scenarios, post(spec)),
    /** A failing agent is reported as `status: "error"` inside a 200, not a 4xx. */
    run: <T = JsonObject>(scenarioId: string) =>
      call<T>(`${scenarios}/${segment(scenarioId)}/run`, post()),
    delete: (scenarioId: string) => call<void>(`${scenarios}/${segment(scenarioId)}`, remove()),
  };
}

export function createPlans(call: Call, base: string) {
  const plans = `${base}/plans`;
  const one = (planId: string) => `${plans}/${segment(planId)}`;
  return {
    list: <T = JsonObject>() => call<T>(plans),
    get: <T = JsonObject>(planId: string) => call<T>(one(planId)),
    /** Draft a plan from a goal; `spec.goal` is required. */
    create: <T = JsonObject>(spec: JsonObject) => call<T>(plans, post(spec)),
    /** 409s once a ledger exists — edit the plan before you start executing it. */
    update: <T = JsonObject>(planId: string, changes: JsonObject) =>
      call<T>(one(planId), patch(changes)),
    execute: <T = JsonObject>(planId: string, options: JsonObject = {}) =>
      call<T>(`${one(planId)}/execute`, post(options)),
    /** Continue durably in the background until complete, blocked or escalated. */
    continue: <T = JsonObject>(planId: string, options: JsonObject = {}) =>
      call<T>(`${one(planId)}/continue`, post(options)),
    delete: (planId: string) => call<void>(one(planId), remove()),
    /** What running every step of the plan is expected to cost. An estimate, not a quote. */
    estimate: <T = JsonObject>(planId: string) => call<T>(`${one(planId)}/estimate`),
    ledger: {
      get: <T = JsonObject>(planId: string) => call<T>(`${one(planId)}/ledger`),
      /** Idempotent: seeding a ledger that already exists returns the existing one. */
      seed: <T = JsonObject>(planId: string) => call<T>(`${one(planId)}/ledger`, post()),
      /** Answers 200 with the emptied ledger rather than a 204. */
      reset: <T = JsonObject>(planId: string) => call<T>(`${one(planId)}/ledger`, remove()),
    },
  };
}

export function createWorkflow(call: Call, base: string) {
  const workflow = `${base}/workflow`;
  const executions = `${workflow}/executions`;
  const one = (executionId: string) => `${executions}/${segment(executionId)}`;
  return {
    graph: <T = JsonObject>() => call<T>(`${workflow}/graph`),
    /** `version` is optimistic concurrency; a stale one is a `GRAPH_VERSION_CONFLICT`. */
    setGraph: <T = JsonObject>(graph: JsonObject) => call<T>(`${workflow}/graph`, put(graph)),
    validate: <T = JsonObject>() => call<T>(`${workflow}/validate`, post()),
    /** Replace the draft canvas with a workflow template's. Needs `manage_agents`. */
    fromTemplate: <T = JsonObject>(templateId: string) =>
      call<T>(`${base}/workflow-from-template/${segment(templateId)}`, post()),
    /** What one run of the canvas is expected to cost. An estimate, not a quote. */
    estimate: <T = JsonObject>() => call<T>(`${workflow}/estimate`),
    /**
     * Run the published canvas. Retried safely: the API replays a repeated key, and the
     * SDK stamps one when `idempotencyKey` is not given. A body with `store: false`
     * refuses a key (422), so none is added.
     */
    execute: <T = JsonObject>(input: JsonObject = {}, options: { idempotencyKey?: string } = {}) =>
      call<T>(`${workflow}/execute`, {
        ...post(input),
        headers: keyHeaders(options.idempotencyKey),
      }),
    executions: <T = JsonObject>(options: PageOptions = {}) => call<T>(`${executions}${page(options)}`),
    execution: <T = JsonObject>(executionId: string) => call<T>(one(executionId)),
    cancel: <T = JsonObject>(executionId: string) => call<T>(`${one(executionId)}/cancel`, post()),
    /** Answer a paused block; `spec.context_id` names which one. */
    resume: <T = JsonObject>(executionId: string, spec: JsonObject) =>
      call<T>(`${one(executionId)}/resume`, post(spec)),
  };
}

/**
 * Human review queues: assign runs to reviewers and collect typed labels.
 *
 * Configuration and progress only. `claim` and `submit` are deliberately absent: both record
 * *who* reviewed an item, and an API key has no reviewer identity — an assignment attributed
 * to nobody cannot support the inter-rater agreement that multi-annotator queues exist to
 * measure. Those two are console-session routes.
 */
export function createAnnotationQueues(call: Call, base: string) {
  const queues = `${base}/annotation-queues`;
  const one = (queueId: string) => `${queues}/${segment(queueId)}`;
  return {
    list: <T = JsonObject[]>() => call<T>(queues),
    /**
     * Create a queue; `spec.name` is required. `feedback_tags` must name dimensions the agent
     * already defines, and `annotators_per_item` above 1 is what turns a worklist into an
     * agreement measurement.
     */
    create: <T = JsonObject>(spec: JsonObject) => call<T>(queues, post(spec)),
    get: <T = JsonObject>(queueId: string) => call<T>(one(queueId)),
    update: <T = JsonObject>(queueId: string, changes: JsonObject) =>
      call<T>(one(queueId), patch(changes)),
    delete: (queueId: string) => call<void>(one(queueId), remove()),
    /** Queue runs for review. Runs already queued are skipped, so re-adding is safe. */
    addItems: <T = JsonObject>(queueId: string, runIds: string[]) =>
      call<T>(`${one(queueId)}/items`, post({ run_ids: runIds })),
    /** How much of the queue is fully reviewed, and who has done the work. */
    progress: <T = JsonObject>(queueId: string) => call<T>(`${one(queueId)}/progress`),
    /** Who has reviewed one item — the raw material for an agreement calculation. */
    assignments: <T = JsonObject[]>(queueId: string, itemId: string) =>
      call<T>(`${one(queueId)}/items/${segment(itemId)}/assignments`),
  };
}
