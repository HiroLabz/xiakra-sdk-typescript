/**
 * The run fields that shape an answer: its output schema, the tools it may use and how it
 * searches knowledge. Shared by `run`, `stream` and `resume` so the three cannot drift.
 *
 * `schema` takes the NAME of a schema saved on the agent (sent as `output_schema`) or a
 * JSON Schema object (sent as `output_schema_inline`, which needs a secret key or a
 * console session). `tools` narrows the agent's own tools for one call and can never add
 * one; `knowledge` narrows its document search the same way.
 */

import type { JsonObject } from "./types";

/** One run's knowledge search choices; both only narrow what the agent is set to. */
export type KnowledgeOptions = {
  /** Passages per search, 1 to 25, for `document_search` and knowledge recall. */
  top_k?: number;
  /** Search only these documents, within the agent's own document scope. */
  document_ids?: string[];
};

/** A saved schema's name, or a JSON Schema object sent with the call. */
export type SchemaOption = string | JsonObject;

type SchemaSource = { defaultOutputSchema?: string | null };
type RunFieldOptions = {
  schema?: SchemaOption;
  tools?: string[];
  knowledge?: KnowledgeOptions;
};

/** The request fields for these options; an empty schema name means the agent's default. */
export function runFields(identity: SchemaSource, options: RunFieldOptions): JsonObject {
  const schema = options.schema || identity.defaultOutputSchema || undefined;
  return {
    ...(typeof schema === "string" ? { output_schema: schema } : {}),
    ...(typeof schema === "object" ? { output_schema_inline: schema } : {}),
    capabilities: options.tools === undefined ? undefined : [...options.tools],
    knowledge: options.knowledge,
  };
}
