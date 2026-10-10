/**
 * What the agent can read: its documents, and the providers that index them.
 *
 * The four provider groups (`vector`, `ocr`, `rerank`, `webSearch`) share one shape
 * because the API does — a GET, an upsert PUT, and a DELETE that resolves back to the
 * inherited tenant config rather than returning empty.
 */

import { DEFAULT_SEARCH_LIMIT, EXTRACT_PATH, HTTP_POST } from "../constants";
import { requestOptions, type RequestOptions } from "../http";
import type { JsonObject } from "../types";
import { extractForm, uploadForm, type DocumentUpload, type ExtractRequest } from "../upload";
import {
  page,
  post,
  put,
  remove,
  segment,
  type Call,
  type LimitOptions,
  type PageOptions,
  type SearchOptions,
} from "./base";

/**
 * One provider slot on an agent.
 *
 * `clear` returns the config that takes over rather than nothing: the route answers
 * 200 with the effective tenant-level settings, because deleting an agent override
 * un-shadows the workspace default instead of leaving the agent with no provider.
 */
function providerConfig(call: Call, base: string, name: string) {
  const path = `${base}/${name}`;
  return {
    get: <T = JsonObject>() => call<T>(path),
    set: <T = JsonObject>(settings: JsonObject) => call<T>(path, put(settings)),
    clear: <T = JsonObject>() => call<T>(path, remove()),
  };
}

export function createKnowledge(call: Call, base: string) {
  const documents = `${base}/documents`;
  return {
    list: <T = JsonObject>(options: PageOptions = {}) => call<T>(`${documents}${page(options)}`),
    get: <T = JsonObject>(documentId: string) => call<T>(`${documents}/${segment(documentId)}`),
    /** Re-fetch a URL-sourced document and re-index it. */
    refresh: <T = JsonObject>(documentId: string) =>
      call<T>(`${documents}/${segment(documentId)}/refresh`, post()),
    /** Upload one document, or hand the API a URL to fetch. Multipart, never JSON. */
    add: <T = JsonObject>(document: DocumentUpload) =>
      call<T>(documents, { method: HTTP_POST, body: uploadForm(document) }),
    search: <T = JsonObject>(text: string, options: SearchOptions = {}) =>
      call<T>(
        `${documents}/search`,
        post({
          query: text,
          limit: options.limit ?? DEFAULT_SEARCH_LIMIT,
          end_user: options.user,
        })
      ),
    /**
     * Pull named fields out of one file, against *this* agent's schema registry.
     *
     * The same route as `client.documents.extract`, reached through a handle: the
     * workspace twin names no agent, so it resolves `schema`, picks a model and bills
     * the call on the API key's default agent whichever sibling the caller meant.
     */
    extract: <T = JsonObject>(request: ExtractRequest, options: RequestOptions = {}) =>
      call<T>(EXTRACT_PATH, {
        method: HTTP_POST,
        body: extractForm(request),
        ...requestOptions(options),
      }),
    chunks: <T = JsonObject>(documentId: string, options: LimitOptions = {}) =>
      call<T>(`${documents}/${segment(documentId)}/chunks${page(options)}`),
    delete: (documentId: string) => call<void>(`${documents}/${segment(documentId)}`, remove()),

    vector: providerConfig(call, base, "vector"),
    ocr: providerConfig(call, base, "ocr"),
    rerank: providerConfig(call, base, "rerank"),
    webSearch: providerConfig(call, base, "web-search"),
  };
}
