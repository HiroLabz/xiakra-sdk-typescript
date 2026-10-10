/**
 * `client.agentSpecs`: the public agent spec format (validate, import, JSON Schema).
 *
 * One versioned document, `apiVersion: hiro.ai/v1`, carries an agent or a tool for export,
 * import and Marketplace listings. Exporting one agent lives on the agent handle
 * (`agent.spec.get`); this namespace holds what is not about one existing agent.
 */

import type { JsonObject } from "../types";
import { post, type Call } from "./base";

export const AGENT_SPECS_PATH = "/v1/agent-specs";

export type SpecFormat = "yaml" | "json";
export type ImportSpecOptions = { format?: SpecFormat; includeSampleDocuments?: boolean };

export function createAgentSpecs(call: Call) {
  return {
    /** The JSON Schema every v1 spec document validates against (no key needed). */
    schema: <T = JsonObject>() => call<T>(`${AGENT_SPECS_PATH}/schema`),
    /** Parse and check a YAML or JSON document without writing anything. */
    validate: <T = JsonObject>(document: string, format?: SpecFormat) =>
      call<T>(`${AGENT_SPECS_PATH}/validate`, post({ document, format: format ?? null })),
    /** Create a new draft agent (or tool) from a document; returns its setup checklist. */
    importSpec: <T = JsonObject>(document: string, options: ImportSpecOptions = {}) =>
      call<T>(
        `${AGENT_SPECS_PATH}/import`,
        post({
          document,
          format: options.format ?? null,
          include_sample_documents: options.includeSampleDocuments ?? true,
        })
      ),
  };
}
