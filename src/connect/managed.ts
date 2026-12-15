/**
 * Xiakra-managed tools served to this agent (ADR-0046 phase 3).
 *
 * A managed tool runs in Xiakra with the workspace's sealed credential. Calling one sends its
 * arguments to `POST /v1/connected/{agentId}/tools/{key}/invoke`. When an approval rule holds
 * the call, the tool first waits for a person to approve it, then runs it once with that
 * approval. Mirrors `hiro_ai.connect._managed`.
 */

import type { JsonSchema, ManagedToolEntry } from "./cache";
import type { ToolArguments } from "./gates";

export type ManagedInvoker = (key: string, args: ToolArguments) => Promise<string>;

/** One tool from Studio, callable from code: `await agent.tool("slack_get_message").call({...})`. */
export class ManagedTool {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;

  constructor(
    private readonly invoke: ManagedInvoker,
    entry: ManagedToolEntry
  ) {
    this.key = String(entry.key ?? "");
    this.name = String(entry.name || this.key);
    this.description = String(entry.description ?? "");
    const schema = entry.input_schema;
    this.inputSchema = schema !== null && typeof schema === "object" && !Array.isArray(schema) ? schema : {};
  }

  /** Run the tool in Xiakra and resolve its output, or a refusal or failure the model can read. Never rejects. */
  call(args: ToolArguments = {}): Promise<string> {
    return this.invoke(this.key, args);
  }

  /** The tool as an OpenAI `tools: [...]` entry. */
  openaiSchema(): { type: "function"; function: { name: string; description: string; parameters: JsonSchema } } {
    return {
      type: "function",
      function: { name: this.name, description: this.description, parameters: this.inputSchema },
    };
  }

  /** The tool as an Anthropic `tools: [...]` entry. */
  anthropicSchema(): { name: string; description: string; input_schema: JsonSchema } {
    return { name: this.name, description: this.description, input_schema: this.inputSchema };
  }

  /**
   * The tool as a Vercel AI SDK tool. Pass the SDK's own `jsonSchema` helper, so the schema is
   * wrapped the way the installed `ai` version expects:
   * `tools: { [t.name]: t.asVercelTool(jsonSchema) }`.
   */
  asVercelTool<S>(jsonSchema: (schema: JsonSchema) => S): {
    description: string;
    inputSchema: S;
    execute: (args: ToolArguments) => Promise<string>;
  } {
    return {
      description: this.description,
      inputSchema: jsonSchema(this.inputSchema),
      execute: (args: ToolArguments) => this.call(args),
    };
  }

  toString(): string {
    return `ManagedTool(${this.key})`;
  }
}
