/**
 * What the agent remembers, who it talked to, and what it can act through.
 *
 * These groups are read-mostly: they report on runs that already happened, or wire
 * up the third-party accounts and schedules that cause the next one.
 */

import { DEFAULT_MEMORY_KIND, DEFAULT_SEARCH_LIMIT, LIMIT_PARAM } from "../constants";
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
  };
}

export function createFeedback(call: Call, base: string) {
  return {
    list: <T = JsonObject[]>(options: LimitOptions = {}) =>
      call<T>(`${base}/feedback${page(options)}`),
    summary: <T = JsonObject>() => call<T>(`${base}/feedback/summary`),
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
  const connections = `${base}/connections`;
  const keys = `${base}/integration-keys`;
  return {
    list: <T = JsonObject[]>() => call<T>(connections),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(connections, post(spec)),
    update: <T = JsonObject>(connectionId: string, changes: JsonObject) =>
      call<T>(`${connections}/${segment(connectionId)}`, patch(changes)),
    authorize: <T = { authorize_url: string }>(provider: string) =>
      call<T>(`${connections}/${segment(provider)}/authorize`, post()),
    delete: (connectionId: string) => call<void>(`${connections}/${segment(connectionId)}`, remove()),

    catalog: <T = JsonObject[]>() => call<T>(`${base}/connectors`),
    integrations: <T = JsonObject[]>() => call<T>(`${base}/integrations`),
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
    subscribe: <T = JsonObject>(triggerId: string, subscription: JsonObject) =>
      call<T>(`${triggers}/${segment(triggerId)}/subscribe`, post(subscription)),
    test: <T = JsonObject>(triggerId: string, payload: JsonObject = {}) =>
      call<T>(`${triggers}/${segment(triggerId)}/test`, post({ payload })),
    logs: <T = JsonObject[]>(triggerId: string) =>
      call<T>(`${triggers}/${segment(triggerId)}/logs`),
    delete: (triggerId: string) => call<void>(`${triggers}/${segment(triggerId)}`, remove()),
  };
}
