/**
 * What the agent remembers, who it talked to, and what it can act through.
 *
 * These groups are read-mostly: they report on runs that already happened, or wire
 * up the third-party accounts and schedules that cause the next one.
 */

import {
  COMMENTS_PATH,
  DEFAULT_MEMORY_KIND,
  DEFAULT_SEARCH_LIMIT,
  LIMIT_PARAM,
  OBSERVABILITY_RUNS_PATH,
  OFFSET_PARAM,
  RUNS_EXPORT_PATH,
  RUNS_IMPORT_PATH,
} from "../constants";
import { filterParam, type Filters } from "../run-filters";
import type { JsonObject } from "../types";
import { createConversationBranches } from "./branches";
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
  type MemoryOptions,
  type PageOptions,
  type SearchOptions,
} from "./base";

export function createMemory(call: Call, base: string) {
  return {
    add: <T = JsonObject>(content: string, options: MemoryOptions = {}) =>
      call<T>(
        `${base}/memory`,
        post({
          items: [
            {
              content,
              kind: options.kind ?? DEFAULT_MEMORY_KIND,
              ...(options.user === undefined ? {} : { end_user: options.user }),
            },
          ],
        })
      ),
    search: <T = JsonObject>(text: string, options: SearchOptions = {}) =>
      call<T>(
        `${base}/memory/search${query({
          q: text,
          end_user: options.user,
          [LIMIT_PARAM]: options.limit ?? DEFAULT_SEARCH_LIMIT,
        })}`
      ),
  };
}

export function createConversations(call: Call, base: string) {
  return {
    ...createConversationBranches(call),
    list: <T = JsonObject[]>(options: PageOptions = {}) =>
      call<T>(`${base}/conversations${page(options)}`),
    summary: <T = JsonObject>() => call<T>(`${base}/conversations/summary`),
  };
}

export function createRuns(call: Call, base: string) {
  return {
    list: <T = JsonObject>(options: PageOptions = {}) => call<T>(`${base}/runs${page(options)}`),
    get: <T = JsonObject>(runId: string) => call<T>(`${base}/runs/${segment(runId)}`),
    /** The runs of other agents this run asked through `ask_agent`. */
    handoffs: <T = JsonObject[]>(runId: string) =>
      call<T>(`${base}/runs/${segment(runId)}/handoffs`),
    /** The action receipts this one run produced. */
    receipts: <T = JsonObject[]>(runId: string) =>
      call<T>(`${base}/runs/${segment(runId)}/receipts`),
    /**
     * This agent's runs matching `filter`, newest first unless sorted. `filter` is a list of
     * conditions (`where("status", "is", "error")`) or the compact
     * `status~is~error;cost_usd~gt~0.02` text; `text` searches previews, details and ids.
     */
    search: <T = JsonObject>(filter: Filters = [], options: RunSearchOptions = {}) =>
      call<T>(
        `${OBSERVABILITY_RUNS_PATH}${query({
          agent_id: agentId(base),
          filter: filterParam(filter),
          search: options.text,
          sort: options.sort,
          direction: options.direction,
          [LIMIT_PARAM]: options.limit,
          [OFFSET_PARAM]: options.offset,
        })}`
      ),
    /**
     * This agent's matching runs as a JSON document (`format: "csv"` gives text). `steps` adds
     * each run's steps and `payloads` their input and output, which needs the permission to
     * read content. The JSON document can be given to `importRuns`.
     */
    export: <T = JsonObject>(filter: Filters = [], options: RunExportOptions = {}) =>
      call<T>(
        `${RUNS_EXPORT_PATH}${query({
          agent_id: agentId(base),
          filter: filterParam(filter),
          format: options.format ?? "json",
          run_ids: options.runIds?.length ? options.runIds.join(",") : undefined,
          include:
            [options.steps ? "steps" : "", options.payloads ? "payloads" : ""]
              .filter(Boolean)
              .join(",") || undefined,
        })}`
      ),
    /**
     * Store the runs of an exported JSON document; ones already stored are skipped. Every run
     * must belong to a Hiro agent in this workspace. The answer lists the run ids
     * `imported`, `skipped` and `failed`.
     */
    importRuns: <T = JsonObject>(document: JsonObject) =>
      call<T>(RUNS_IMPORT_PATH, post(document)),
  };
}

export type RunSearchOptions = {
  text?: string;
  sort?: string;
  direction?: "asc" | "desc";
  limit?: number;
  offset?: number;
};

export type RunExportOptions = {
  runIds?: readonly string[];
  steps?: boolean;
  payloads?: boolean;
  format?: "json" | "csv";
};

function agentId(base: string): string {
  return decodeURIComponent(base.slice(base.lastIndexOf("/") + 1));
}

export type CommentTarget = "run" | "span" | "conversation";

export type ScoreTarget = {
  runId?: string;
  spanId?: string;
  conversationId?: string;
  comment?: string;
};

const AGENT_FEEDBACK_SUFFIX = "/trace-feedback";

export function createFeedback(call: Call, base: string) {
  return {
    list: <T = JsonObject[]>(options: LimitOptions = {}) =>
      call<T>(`${base}/feedback${page(options)}`),
    summary: <T = JsonObject>() => call<T>(`${base}/feedback/summary`),
    /**
     * Score a run, one of its steps, or a conversation with one of your score types.
     * `scoreType` is the score type's id; name the run, the step (with its run) or the
     * conversation. `value` must fit the score type: a boolean, a number in range, or a category.
     */
    score: <T = JsonObject>(scoreType: string, value: boolean | number | string, target: ScoreTarget) =>
      call<T>(
        `${base}${AGENT_FEEDBACK_SUFFIX}`,
        post({
          config_id: scoreType,
          value,
          ...(target.runId === undefined ? {} : { run_id: target.runId }),
          ...(target.spanId === undefined ? {} : { span_id: target.spanId }),
          ...(target.conversationId === undefined ? {} : { conversation_id: target.conversationId }),
          ...(target.comment === undefined ? {} : { comment: target.comment }),
        })
      ),
    /** Add a comment to a `run`, `span` or `conversation` by its id. */
    comment: <T = JsonObject>(targetKind: CommentTarget, targetId: string, body: string) =>
      call<T>(
        COMMENTS_PATH,
        post({ target_kind: targetKind, target_id: targetId, body })
      ),
  };
}

/** End users this agent has seen, as the API's `principal` rows. */
export function createCustomers(call: Call, base: string) {
  const customers = `${base}/customers`;
  return {
    list: <T = JsonObject[]>(options: LimitOptions = {}) =>
      call<T>(`${customers}${query({ [LIMIT_PARAM]: options.limit })}`),
    create: <T = JsonObject>(customer: JsonObject) => call<T>(customers, post(customer)),
  };
}

/** The replacement secret for a stored credential; the secret itself is never echoed back. */
export type RotateKeyOptions = { apiKey: string; apiSecret?: string; expiresAt?: string };

export function rotateBody(secret: RotateKeyOptions): JsonObject {
  return {
    api_key: secret.apiKey,
    ...(secret.apiSecret === undefined ? {} : { api_secret: secret.apiSecret }),
    ...(secret.expiresAt === undefined ? {} : { expires_at: secret.expiresAt }),
  };
}

export function createConnections(call: Call, base: string) {
  const keys = `${base}/integration-keys`;
  return {
    keys: {
      list: <T = JsonObject[]>() => call<T>(keys),
      set: <T = JsonObject>(slug: string, credentials: JsonObject) =>
        call<T>(`${keys}/${segment(slug)}`, put(credentials)),
      /** Promote a prior encrypted generation as a new audited generation. */
      rollback: <T = JsonObject>(slug: string, version: number) =>
        call<T>(`${keys}/${segment(slug)}/rollback`, post({ version })),
      /**
       * Replace this agent's own credential secret; the credential keeps its id.
       * `expiresAt` is an ISO 8601 timestamp. Needs the `manage_agents` permission.
       */
      rotate: <T = JsonObject>(slug: string, secret: RotateKeyOptions) =>
        call<T>(`${keys}/${segment(slug)}/rotate`, post(rotateBody(secret))),
      /** Set when this agent's own credential expires; `null` clears the date. */
      setExpiry: <T = JsonObject>(slug: string, expiresAt: string | null) =>
        call<T>(`${keys}/${segment(slug)}/expiry`, put({ expires_at: expiresAt })),
      delete: (slug: string) => call<void>(`${keys}/${segment(slug)}`, remove()),
    },
  };
}

export function createTriggers(call: Call, base: string) {
  const triggers = `${base}/triggers`;
  return {
    list: <T = JsonObject[]>() => call<T>(triggers),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(triggers, post(spec)),
    update: <T = JsonObject>(triggerId: string, changes: JsonObject) =>
      call<T>(`${triggers}/${segment(triggerId)}`, patch(changes)),
    test: <T = JsonObject>(triggerId: string, payload: JsonObject = {}) =>
      call<T>(`${triggers}/${segment(triggerId)}/test`, post({ payload })),
    logs: <T = JsonObject[]>(triggerId: string) =>
      call<T>(`${triggers}/${segment(triggerId)}/logs`),
    delete: (triggerId: string) => call<void>(`${triggers}/${segment(triggerId)}`, remove()),
  };
}
