import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { Manifest, ManifestAgent } from "../types";
import { DuplicateIdentifierError, emitClient } from "./emit-client";

function syntaxErrorsIn(source: string): string[] {
  const file = ts.createSourceFile("hiro.generated.ts", source, ts.ScriptTarget.ES2022, true);
  return (file as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.map(
    (diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")
  );
}

const supportBot: ManifestAgent = {
  id: "3f1a6c22-0000-4000-8000-000000000001",
  slug: "support-bot",
  name: "Support Agent",
  description: "Answers billing questions.",
  output_schemas: [
    {
      name: "reply",
      fields: [
        { name: "answer", type: "string", required: true, repeated: false, enum_values: [], fields: [] },
      ],
    },
  ],
  default_output_schema: "reply",
  tables: [
    { id: "tbl_1", name: "tickets", columns: [{ name: "subject", type: "string", required: true }] },
  ],
  subagents: [],
  enabled_tools: [],
};

const manifest: Manifest = {
  version: 1,
  tenant_id: "tnt_1",
  product: "acme-app",
  livemode: true,
  tools: [],
  agents: [supportBot],
};

describe("emitClient", () => {
  it("emits one property per agent, named from the slug", () => {
    expect(emitClient(manifest)).toContain("export const supportBot");
  });

  it("embeds the agent id, not the slug, as the wire identifier", () => {
    expect(emitClient(manifest)).toContain('id: "3f1a6c22-0000-4000-8000-000000000001"');
  });

  it("puts the display name in a doc comment only", () => {
    const source = emitClient(manifest);
    expect(source).toContain("Support Agent");
    expect(source).not.toContain("name: identity.name");
  });

  it("emits the default output schema as the ask() return type", () => {
    const source = emitClient(manifest);
    expect(source).toContain("export interface SupportBotReply");
    expect(source).toContain("answer: string;");
    expect(source).toContain("createAgent<SupportBotReply>");
  });

  it("emits a row type per agent-owned table", () => {
    const source = emitClient(manifest);
    expect(source).toContain("export interface SupportBotTicketsRow");
    expect(source).toContain("subject: string;");
  });

  it("names the default schema so ask() gets it without the caller asking", () => {
    expect(emitClient(manifest)).toContain('defaultOutputSchema: "reply"');
  });

  it("collects every agent onto one hiro root", () => {
    const source = emitClient(manifest);
    expect(source).toContain("export const hiro = {");
    expect(source).toContain("  supportBot,");
  });

  it("marks the file generated so nobody hand-edits it", () => {
    expect(emitClient(manifest)).toContain("do not edit");
  });

  it("refuses to guess when two slugs collide", () => {
    const colliding: Manifest = {
      ...manifest,
      agents: [
        { ...supportBot, slug: "my-bot", id: "a" },
        { ...supportBot, slug: "my_bot", id: "b" },
      ],
    };
    expect(() => emitClient(colliding)).toThrow(DuplicateIdentifierError);
  });

  it("names both colliding slugs and the identifier they fight over", () => {
    const colliding: Manifest = {
      ...manifest,
      agents: [
        { ...supportBot, slug: "my-bot", id: "a" },
        { ...supportBot, slug: "my_bot", id: "b" },
      ],
    };
    expect(() => emitClient(colliding)).toThrow(/my-bot/);
    expect(() => emitClient(colliding)).toThrow(/my_bot/);
    expect(() => emitClient(colliding)).toThrow(/myBot/);
  });

  it("refuses two agents that share an id, which would be an impossible workspace", () => {
    const duplicated: Manifest = {
      ...manifest,
      agents: [
        { ...supportBot, slug: "one", id: "same" },
        { ...supportBot, slug: "two", id: "same" },
      ],
    };
    expect(() => emitClient(duplicated)).toThrow(DuplicateIdentifierError);
  });

  it("emits a compilable client for an agent with no schemas or tables", () => {
    const bare: Manifest = {
      ...manifest,
      agents: [
        { ...supportBot, output_schemas: [], default_output_schema: null, tables: [] },
      ],
    };
    const source = emitClient(bare);
    expect(source).toContain("createAgent<Record<string, unknown>>");
    expect(source).not.toContain("defaultOutputSchema");
  });

  it("emits an empty but valid module for a workspace with no agents", () => {
    const source = emitClient({ ...manifest, agents: [] });
    expect(source).toContain("export const hiro = {");
    expect(source).not.toContain("createAgent<");
  });

  it("emits source TypeScript can actually parse", () => {
    expect(syntaxErrorsIn(emitClient(manifest))).toEqual([]);
    expect(syntaxErrorsIn(emitClient({ ...manifest, agents: [] }))).toEqual([]);
  });

  it("stays parseable for nested, enum, repeated and multi-table agents", () => {
    const gnarly: Manifest = {
      ...manifest,
      agents: [
        {
          ...supportBot,
          slug: "2fa-helper",
          id: "agent_2",
          name: 'Agent "quoted" \\ name',
          description: null,
          output_schemas: [
            {
              name: "triage",
              fields: [
                {
                  name: "urgency",
                  type: "enum",
                  required: true,
                  repeated: false,
                  enum_values: ["low", "high"],
                  fields: [],
                },
                {
                  name: "vendor",
                  type: "object",
                  required: false,
                  repeated: true,
                  enum_values: [],
                  fields: [
                    {
                      name: "id",
                      type: "string",
                      required: true,
                      repeated: false,
                      enum_values: [],
                      fields: [],
                    },
                  ],
                },
              ],
            },
          ],
          default_output_schema: "triage",
          tables: [
            {
              id: "tbl_1",
              name: "tickets",
              columns: [{ name: "subject", type: "string", required: true }],
            },
            {
              id: "tbl_2",
              name: "audit_log",
              columns: [{ name: "meta", type: "json", required: false }],
            },
          ],
        },
      ],
    };
    const source = emitClient(gnarly);
    expect(syntaxErrorsIn(source)).toEqual([]);
    expect(source).toContain("export const agent2faHelper");
    expect(source).toContain("export interface Agent2faHelperAuditLogRow");
    expect(source).toContain(`urgency: "low" | "high";`);
    expect(source).toContain("vendor?: { id: string }[];");
  });

  /** The row types collapse the same way an output-schema name does, and just as quietly. */
  it.each([
    ["two tables of one agent that pascal-case alike", "foo-bar", "foo_bar", "reply"],
    ["a row type against a schema named for the same row", "tickets", "audit_log", "tickets-row"],
  ])("gives every interface its own name: %s", (_case, first, second, schema) => {
    const source = emitClient({
      ...manifest,
      agents: [
        {
          ...supportBot,
          output_schemas: [{ name: schema, fields: [] }],
          default_output_schema: schema,
          tables: [
            { id: "tbl_1", name: first, columns: [{ name: "a", type: "string", required: true }] },
            { id: "tbl_2", name: second, columns: [{ name: "b", type: "string", required: true }] },
          ],
        },
      ],
    });
    const declared = [...source.matchAll(/export interface (\w+)/g)].map((match) => match[1]);
    expect(declared).toHaveLength(3);
    expect(new Set(declared).size).toBe(declared.length);
  });

  it("bakes the workspace product into the client, so ask() needs no extra argument", () => {
    expect(emitClient(manifest)).toContain('createClient({ product: "acme-app" })');
  });

  it("falls back to the client's own product resolution when the manifest omits one", () => {
    expect(emitClient({ ...manifest, product: "" })).toContain("createClient()");
  });
});
