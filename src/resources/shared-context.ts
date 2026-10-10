/**
 * The workspace's shared business context: knowledge, facts and tables every agent reads.
 *
 * `client.workspace` holds the three shared stores; `agent.sharedContext` answers what one
 * agent receives from them, who it may ask, and moves its own documents or tables into the
 * workspace. Kept apart from `client.memory`, the older cross-agent search.
 */

import { DEFAULT_SEARCH_LIMIT, HTTP_POST } from "../constants";
import type { JsonObject } from "../types";
import { uploadForm, type DocumentUpload } from "../upload";
import { page, post, query, remove, segment, type Call, type PageOptions } from "./base";
import { createTables } from "./tables";

const WORKSPACE_PATH = "/v1/workspace";
const KNOWLEDGE_PATH = `${WORKSPACE_PATH}/knowledge`;
const FACTS_PATH = `${WORKSPACE_PATH}/memory`;

export type FactStatus = "approved" | "pending";
export type FactListOptions = PageOptions & { status?: FactStatus };

export function createSharedWorkspace(call: Call) {
  const documents = `${KNOWLEDGE_PATH}/documents`;
  const document = (documentId: string) => `${documents}/${segment(documentId)}`;
  const fact = (factId: string) => `${FACTS_PATH}/${segment(factId)}`;
  return {
    knowledge: {
      list: <T = JsonObject>(options: PageOptions = {}) => call<T>(`${documents}${page(options)}`),
      get: <T = JsonObject>(documentId: string) => call<T>(document(documentId)),
      /** Upload one document, or hand the API a URL to fetch. Multipart, never JSON. */
      add: <T = JsonObject>(upload: DocumentUpload) =>
        call<T>(documents, { method: HTTP_POST, body: uploadForm(upload) }),
      delete: (documentId: string) => call<void>(document(documentId), remove()),
      /** Re-fetch a URL-sourced shared document and re-index it. */
      refresh: <T = JsonObject>(documentId: string) =>
        call<T>(`${document(documentId)}/refresh`, post()),
      chunks: <T = JsonObject>(documentId: string) => call<T>(`${document(documentId)}/chunks`),
      search: <T = JsonObject>(text: string, options: { limit?: number } = {}) =>
        call<T>(
          `${KNOWLEDGE_PATH}/search`,
          post({ query: text, limit: options.limit ?? DEFAULT_SEARCH_LIMIT })
        ),
    },
    memory: {
      list: <T = JsonObject>(options: FactListOptions = {}) =>
        call<T>(
          `${FACTS_PATH}${query({ status: options.status, limit: options.limit, offset: options.offset })}`
        ),
      add: <T = JsonObject>(content: string) => call<T>(FACTS_PATH, post({ content })),
      approve: <T = JsonObject>(factId: string) => call<T>(`${fact(factId)}/approve`, post()),
      delete: (factId: string) => call<void>(fact(factId), remove()),
    },
    tables: createTables(call, WORKSPACE_PATH),
  };
}

export function createAgentSharedContext(call: Call, base: string) {
  return {
    /** The exact business context block this agent receives, with counts. */
    preview: <T = JsonObject>() => call<T>(`${base}/shared-context`),
    /** The agents this agent may ask through `ask_agent`, and who may ask it. */
    handoffTargets: <T = JsonObject>() => call<T>(`${base}/handoff-targets`),
    shareDocument: <T = JsonObject>(documentId: string) =>
      call<T>(`${base}/documents/${segment(documentId)}/share`, post()),
    shareTable: <T = JsonObject>(tableId: string) =>
      call<T>(`${base}/tables/${segment(tableId)}/share`, post()),
  };
}
