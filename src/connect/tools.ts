/**
 * Describe the tools a codebase defines, so Xiakra can show them in Studio (ADR-0046 phase 2).
 *
 * Only the name, description and input schema are read, never arguments or results. Supported
 * shapes:
 *
 * - Vercel AI SDK `tool({ description, inputSchema | parameters })`, in a record keyed by name
 * - OpenAI function tools (`{ type: "function", function: { name, description, parameters } }`)
 * - Anthropic tools (`{ name, description, input_schema }`)
 * - LangChain.js tools (`name`, `description`, `schema`)
 * - plain named functions (an empty schema: JavaScript keeps no parameter types)
 *
 * A zod schema is turned into JSON Schema with its own `toJSONSchema()` (zod 4) or the Standard
 * Schema `jsonSchema` hook; anything else becomes `{}`. Anything unrecognised is skipped, never
 * an error. Mirrors `hiro_ai.connect._tools`.
 */

import type { JsonSchema } from "./cache";

export const MAX_NAME_LENGTH = 128;
export const MAX_DESCRIPTION_LENGTH = 2000;
export const MAX_FRAMEWORK_LENGTH = 64;
export const MAX_TOOLS = 200;

export type ToolSpec = {
  name: string;
  description: string;
  input_schema: JsonSchema;
  framework: string;
};

export type DescribeOptions = { framework?: string; name?: string };

type Loose = Record<string, unknown>;

function isRecord(value: unknown): value is Loose {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function call(owner: Loose, method: string, ...args: unknown[]): unknown {
  const fn = owner[method];
  if (typeof fn !== "function") return undefined;
  try {
    return (fn as (...a: unknown[]) => unknown).apply(owner, args);
  } catch {
    return undefined;
  }
}

/** `schema` as JSON Schema: a zod or Vercel schema converted, a plain JSON Schema as is, else `{}`. */
export function toJsonSchema(schema: unknown): JsonSchema {
  if (!isRecord(schema)) return {};
  const zod = call(schema, "toJSONSchema");
  if (isRecord(zod)) return zod;
  if (isRecord(schema.jsonSchema)) return schema.jsonSchema;
  const standard = schema["~standard"];
  if (isRecord(standard) && isRecord(standard.jsonSchema)) {
    const converted = call(standard.jsonSchema, "input", { target: "draft-2020-12" });
    if (isRecord(converted)) return converted;
  }
  if ("~standard" in schema || "_def" in schema || "_zod" in schema) return {};
  return schema;
}

function spec(name: string, description: unknown, schema: unknown, framework: string): ToolSpec {
  return { name, description: text(description), input_schema: toJsonSchema(schema), framework };
}

/** A Vercel AI SDK tool: `execute` and a schema, but no name of its own. */
export function isVercelTool(tool: unknown): boolean {
  return (
    isRecord(tool) &&
    typeof tool.invoke !== "function" &&
    ("inputSchema" in tool || "parameters" in tool || typeof tool.execute === "function")
  );
}

/** A LangChain.js tool: a name and an `invoke` method. */
export function isLangChainTool(tool: unknown): tool is Loose & { name: string } {
  return isRecord(tool) && typeof tool.name === "string" && !!tool.name && typeof tool.invoke === "function";
}

/** One tool as Xiakra stores it, or `undefined` when the shape is not recognised. */
export function describe(tool: unknown, options: DescribeOptions = {}): ToolSpec | undefined {
  const { framework, name } = options;
  if (typeof tool === "function") {
    const named = name || tool.name;
    return named ? spec(named, "", {}, framework ?? "typescript") : undefined;
  }
  if (!isRecord(tool)) return undefined;
  if (tool.type === "function" && isRecord(tool.function)) {
    const fn = tool.function;
    const named = name || text(fn.name);
    return named ? spec(named, fn.description, fn.parameters, framework ?? "openai") : undefined;
  }
  if (isLangChainTool(tool)) {
    return spec(name || tool.name, tool.description, tool.schema, framework ?? "langchain");
  }
  if (typeof tool.name === "string" && tool.name && "input_schema" in tool) {
    return spec(name || tool.name, tool.description, tool.input_schema, framework ?? "anthropic");
  }
  if (isVercelTool(tool)) {
    const named = name || text(tool.name);
    return named
      ? spec(named, tool.description, tool.inputSchema ?? tool.parameters, framework ?? "vercel-ai")
      : undefined;
  }
  if (typeof tool.name === "string" && tool.name) {
    return spec(name || tool.name, tool.description, tool.parameters ?? tool.schema, framework ?? "typescript");
  }
  return undefined;
}

/** Whether `tools` is a record of tools keyed by name (the Vercel AI SDK's shape), not one tool. */
export function isToolRecord(tools: unknown): tools is Loose {
  if (!isRecord(tools) || Symbol.iterator in tools) return false;
  if (typeof tools.name === "string" || tools.type === "function" || isVercelTool(tools)) return false;
  return Object.values(tools).length > 0;
}

/** Every recognised tool, the first one winning when two share a name. */
export function describeAll(tools: unknown, options: { framework?: string } = {}): ToolSpec[] {
  const found = new Map<string, ToolSpec>();
  const add = (item: unknown, name?: string): void => {
    const described = describe(item, { framework: options.framework, name });
    if (described !== undefined && !found.has(described.name)) found.set(described.name, described);
  };
  if (isToolRecord(tools)) {
    for (const [name, item] of Object.entries(tools)) add(item, name);
  } else if (tools !== null && typeof tools === "object" && Symbol.iterator in tools) {
    for (const item of tools as Iterable<unknown>) add(item);
  } else {
    add(tools);
  }
  return [...found.values()];
}

/** The wire form of one spec, cut to the lengths the API accepts. */
export function payload(tool: ToolSpec): ToolSpec {
  return {
    name: tool.name.slice(0, MAX_NAME_LENGTH),
    description: tool.description.slice(0, MAX_DESCRIPTION_LENGTH),
    input_schema: tool.input_schema,
    framework: tool.framework.slice(0, MAX_FRAMEWORK_LENGTH),
  };
}

/** Whether the API accepts `name`: not blank and no whitespace (`payload` cuts it to 128). */
export function validName(name: string): boolean {
  return name.length > 0 && !/\s/.test(name);
}
