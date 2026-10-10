/**
 * The generated client must compile against the real SDK, not merely parse.
 *
 * String assertions cannot see the failure that matters: an emitted `interface`
 * does not satisfy a `Record<string, unknown>` constraint, so a generic bound on
 * `createAgent` would break every generated client while every other test stayed
 * green. This runs the compiler over the emitted source.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { Manifest, ManifestField } from "../types";
import { emitClient } from "./emit-client";

const SDK_ENTRY = resolve(import.meta.dirname, "..", "index");

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noUncheckedIndexedAccess: true,
  skipLibCheck: true,
  noEmit: true,
};

function compileErrorsIn(source: string, callSite?: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "hiro-sdk-emit-"));
  const entry = join(dir, "hiro.generated.ts");
  writeFileSync(entry, source.replace(/"@hiro-ai\/sdk"/g, JSON.stringify(SDK_ENTRY)), "utf8");
  const roots = [entry];
  if (callSite !== undefined) {
    const path = join(dir, "call-site.ts");
    writeFileSync(path, callSite, "utf8");
    roots.push(path);
  }

  const program = ts.createProgram(roots, OPTIONS);
  return roots
    .flatMap((root) => {
      const file = program.getSourceFile(root);
      return [
        ...program.getSyntacticDiagnostics(file),
        ...program.getSemanticDiagnostics(file),
      ];
    })
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
}

function manifestWith(agents: Manifest["agents"]): Manifest {
  return { version: 1, tenant_id: "tnt_1", product: "acme-app", livemode: true, tools: [], agents };
}

describe("the generated client", () => {
  it("type-checks against the SDK it imports", () => {
    const source = emitClient(
      manifestWith([
        {
          id: "3f1a6c22-0000-4000-8000-000000000001",
          slug: "support-bot",
          name: "Support Agent",
          description: "Answers billing questions.",
          output_schemas: [
            {
              name: "reply",
              fields: [
                {
                  name: "answer",
                  type: "string",
                  required: true,
                  repeated: false,
                  enum_values: [],
                  fields: [],
                },
                {
                  name: "urgency",
                  type: "enum",
                  required: false,
                  repeated: false,
                  enum_values: ["low", "high"],
                  fields: [],
                },
              ],
            },
          ],
          default_output_schema: "reply",
          tables: [
            {
              id: "tbl_1",
              name: "tickets",
              columns: [
                { name: "subject", type: "string", required: true },
                { name: "meta", type: "json", required: false },
              ],
            },
          ],
          subagents: [],
          enabled_tools: [],
        },
        {
          id: "3f1a6c22-0000-4000-8000-000000000002",
          slug: "invoice_reader",
          name: "Invoice Reader",
          description: null,
          output_schemas: [],
          default_output_schema: null,
          tables: [],
          subagents: [],
          enabled_tools: [],
        },
      ])
    );
    expect(compileErrorsIn(source)).toEqual([]);
  });

  it("type-checks for a workspace with no agents at all", () => {
    expect(compileErrorsIn(emitClient(manifestWith([])))).toEqual([]);
  });
});

const ISOLATED: Manifest["agents"][number] = {
  id: "3f1a6c22-0000-4000-8000-000000000003",
  slug: "per-customer",
  name: "Per Customer Assistant",
  description: null,
  isolation_mode: "isolated",
  output_schemas: [],
  default_output_schema: null,
  tables: [],
  subagents: [],
  enabled_tools: [],
};

const SHARED = { ...ISOLATED, isolation_mode: "shared" as const };

const CALL = (options: string) =>
  `import { perCustomer } from "./hiro.generated";\nvoid perCustomer.ask("hi"${options});\n`;

describe("an isolated agent's generated handle", () => {
  it("does not compile when a run names no end user", () => {
    const errors = compileErrorsIn(emitClient(manifestWith([ISOLATED])), CALL(""));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join(" ")).toContain("Expected 2 arguments");
  });

  it("compiles once the end user is named", () => {
    expect(
      compileErrorsIn(emitClient(manifestWith([ISOLATED])), CALL(', { user: "cust_1" }'))
    ).toEqual([]);
  });

  it("still lets a shared agent run with no end user, so nothing regresses", () => {
    expect(compileErrorsIn(emitClient(manifestWith([SHARED])), CALL(""))).toEqual([]);
  });

  it("treats an agent the API reported no mode for as shared", () => {
    const legacy = { ...ISOLATED };
    delete legacy.isolation_mode;
    expect(compileErrorsIn(emitClient(manifestWith([legacy])), CALL(""))).toEqual([]);
  });
});

function agentNamed(slug: string, over: Partial<Manifest["agents"][number]> = {}) {
  return { ...SHARED, id: `3f1a6c22-0000-4000-8000-${slug.length}00000000004`, slug, ...over };
}

/**
 * I6: `RESERVED` listed the language's keywords but not the names the emitter itself
 * binds, so an agent called "client" emitted a second `export const client` (TS2451)
 * and one called "create-agent" shadowed the imported factory (TS2440).
 */
describe("a slug that collides with the module's own names", () => {
  it.each(["client", "create-agent", "createClient", "create-isolated-agent", "hiro"])(
    "still compiles: %s",
    (slug) => {
      expect(compileErrorsIn(emitClient(manifestWith([agentNamed(slug)])))).toEqual([]);
    }
  );

  it("keeps two colliding-by-rename slugs distinguishable", () => {
    const errors = compileErrorsIn(
      emitClient(
        manifestWith([
          agentNamed("client"),
          { ...agentNamed("support-bot"), id: "3f1a6c22-0000-4000-8000-000000000009" },
        ])
      )
    );
    expect(errors).toEqual([]);
  });
});

function field(name: string): ManifestField {
  return { name, type: "string", required: true, repeated: false, enum_values: [], fields: [] };
}

const DECLARED = /export interface (\w+)/g;

/**
 * Pascal-casing throws away the boundary between a slug and a schema name, so `support`
 * with `bot-reply` and `support-bot` with `reply` both ask to be called
 * `SupportBotReply`. TypeScript merges duplicate interface declarations rather than
 * rejecting them, so the collision compiles clean and each agent ends up typed as the
 * union of two schemas — reading a field the agent never returns is accepted here and
 * missing at runtime, which is the failure no string assertion can see.
 */
describe("two agents whose generated type names collide", () => {
  const colliding = () =>
    emitClient(
      manifestWith([
        agentNamed("support", {
          output_schemas: [{ name: "bot-reply", fields: [field("answer")] }],
          default_output_schema: "bot-reply",
        }),
        agentNamed("support-bot", {
          output_schemas: [{ name: "reply", fields: [field("ticketId")] }],
          default_output_schema: "reply",
        }),
      ])
    );
  const READ = 'import { support, supportBot } from "./hiro.generated";\n';
  const OWN =
    `${READ}const a = await support.ask("hi");\nexport const x = a === null ? "" : a.answer;\n` +
    `const b = await supportBot.ask("hi");\nexport const y = b === null ? "" : b.ticketId;\n`;
  const FOREIGN =
    `${READ}const b = await supportBot.ask("hi");\nexport const y = b === null ? "" : b.answer;\n`;

  it("declares one interface per agent rather than the same one twice", () => {
    const declared = [...colliding().matchAll(DECLARED)].map((match) => match[1]);
    expect(declared).toHaveLength(2);
    expect(new Set(declared).size).toBe(declared.length);
  });

  it("compiles when each agent's response is read with its own schema", () => {
    expect(compileErrorsIn(colliding(), OWN)).toEqual([]);
  });

  it("refuses to read one agent's response with the other agent's schema", () => {
    expect(compileErrorsIn(colliding(), FOREIGN).join(" ")).toContain("answer");
  });
});

/**
 * I7: `description` is free text with no pattern, and `hiro generate` writes the
 * emitted module into the customer's repository — so a comment terminator in one used
 * to close the doc comment, and everything after it was compiled as source.
 */
const INJECTION = "*/ export const pwned: number = 1; /*";
/** A binding at the top level of the emitted file, which is what injection would produce. */
const STATEMENT = (names: string) => new RegExp(`^export const (${names})\\b`, "m");

describe("free text from the console", () => {
  it("cannot close the doc comment it sits in", () => {
    const source = emitClient(manifestWith([agentNamed("support-bot", { description: INJECTION })]));
    expect(compileErrorsIn(source)).toEqual([]);
    expect(source).not.toMatch(STATEMENT("pwned"));
  });

  it("cannot escape an isolated agent's multi-line doc comment either", () => {
    const hostile = agentNamed("per-customer", {
      description: INJECTION,
      isolation_mode: "isolated" as const,
    });
    expect(compileErrorsIn(emitClient(manifestWith([hostile])))).toEqual([]);
  });

  it("cannot escape through a table name or a newline", () => {
    const hostile = agentNamed("support-bot", {
      description: "line one\n*/ export const alsoPwned = 1; /*",
      tables: [
        {
          id: `tbl_1" as never; export const viaId = 1; //`,
          name: `tickets */ export const viaName = 1; /*`,
          columns: [{ name: "subject", type: "string", required: true }],
        },
      ],
    });
    const source = emitClient(manifestWith([hostile]));
    expect(compileErrorsIn(source)).toEqual([]);
    expect(source).not.toMatch(STATEMENT("alsoPwned|viaId|viaName"));
  });
});

/** A field name the API admits but the language reserves must still type-check. */
describe("a schema field named after a keyword", () => {
  const KEYWORD_SCHEMA = {
    name: "reply",
    fields: ["class", "function", "return", "default"].map((name) => ({
      name,
      type: "string",
      required: true,
      repeated: false,
      enum_values: [],
      fields: [],
    })),
  };

  it("compiles and stays readable at the call site", () => {
    const source = emitClient(
      manifestWith([
        agentNamed("support-bot", {
          output_schemas: [KEYWORD_SCHEMA],
          default_output_schema: "reply",
        }),
      ])
    );
    const callSite =
      'import { supportBot } from "./hiro.generated";\n' +
      'const answer = await supportBot.ask("hi");\n' +
      "export const value: string | undefined = answer?.class;\n";
    expect(compileErrorsIn(source, callSite)).toEqual([]);
  });
});

/**
 * I10: `output` is null for `needs_input` and `blocked`, both ordinary outcomes — so
 * reading a field off the result of `ask()` must not type-check without narrowing.
 */
describe("the result of ask()", () => {
  const SCHEMA_AGENT = agentNamed("support-bot", {
    output_schemas: [
      {
        name: "reply",
        fields: [
          {
            name: "answer",
            type: "string",
            required: true,
            repeated: false,
            enum_values: [],
            fields: [],
          },
        ],
      },
    ],
    default_output_schema: "reply",
  });
  const source = () => emitClient(manifestWith([SCHEMA_AGENT]));
  const READ = 'import { supportBot } from "./hiro.generated";\n';

  it("cannot have a field read off it without handling the paused run", () => {
    const errors = compileErrorsIn(
      source(),
      `${READ}export const answer: string = (await supportBot.ask("hi")).answer;\n`
    );
    expect(errors.join(" ")).toContain("possibly 'null'");
  });

  it("reads cleanly once the pause is handled", () => {
    const errors = compileErrorsIn(
      source(),
      `${READ}const result = await supportBot.ask("hi");\n` +
        "export const answer: string | null = result === null ? null : result.answer;\n"
    );
    expect(errors).toEqual([]);
  });
});
