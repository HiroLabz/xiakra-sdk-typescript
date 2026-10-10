import { describe, expect, it } from "vitest";
import type { ManifestField } from "../types";
import { emitOutputSchema, emitTableRow, pascalCase, TypeNames, tsIdentifier } from "./emit-types";

function field(overrides: Partial<ManifestField> & { name: string }): ManifestField {
  return {
    type: "string",
    required: true,
    repeated: false,
    enum_values: [],
    fields: [],
    ...overrides,
  };
}

describe("tsIdentifier", () => {
  it("camel-cases a slug", () => {
    expect(tsIdentifier("support-bot")).toBe("supportBot");
    expect(tsIdentifier("invoice_reader")).toBe("invoiceReader");
  });

  it("prefixes a leading digit so the identifier is legal", () => {
    expect(tsIdentifier("2fa-helper")).toBe("agent2faHelper");
  });

  it("suffixes reserved and taken names", () => {
    expect(tsIdentifier("class")).toBe("classAgent");
    expect(tsIdentifier("raw")).toBe("rawAgent");
  });

  it("drops characters that cannot appear in an identifier", () => {
    expect(tsIdentifier("bot.v2")).toBe("botV2");
  });

  it("folds an accent rather than splitting the word around it", () => {
    expect(tsIdentifier("héllo-bot")).toBe("helloBot");
  });

  it("refuses a slug that leaves nothing to name", () => {
    expect(() => tsIdentifier("---")).toThrow(/cannot be turned into/i);
  });
});

describe("pascalCase", () => {
  it("upper-cases the first letter of the identifier", () => {
    expect(pascalCase("support-bot")).toBe("SupportBot");
    expect(pascalCase("class")).toBe("ClassAgent");
  });
});

describe("TypeNames", () => {
  it("hands a name to one owner and the next asker a new one", () => {
    const names = new TypeNames();
    const asked = [1, 2, 3].map(() => names.take("SupportBotReply"));
    expect(asked).toEqual(["SupportBotReply", "SupportBotReply2", "SupportBotReply3"]);
    expect(names.take("SupportBotReply2")).toBe("SupportBotReply22");
  });
});

describe("emitOutputSchema", () => {
  it("maps field types, optionality, enums and arrays", () => {
    const out = emitOutputSchema({
      name: "triage",
      fields: [
        field({ name: "answer" }),
        field({ name: "score", type: "integer", required: false }),
        field({ name: "tags", repeated: true }),
        field({ name: "urgency", type: "enum", enum_values: ["low", "high"] }),
        field({ name: "ok", type: "boolean" }),
        field({ name: "ratio", type: "number" }),
      ],
    });
    expect(out).toContain("answer: string;");
    expect(out).toContain("score?: number;");
    expect(out).toContain("tags: string[];");
    expect(out).toContain(`urgency: "low" | "high";`);
    expect(out).toContain("ok: boolean;");
    expect(out).toContain("ratio: number;");
  });

  it("nests object fields", () => {
    const out = emitOutputSchema({
      name: "invoice",
      fields: [
        field({
          name: "vendor",
          type: "object",
          fields: [field({ name: "id" })],
        }),
      ],
    });
    expect(out).toContain("vendor: { id: string };");
  });

  it("marks a nested optional child optional too", () => {
    const out = emitOutputSchema({
      name: "invoice",
      fields: [
        field({
          name: "vendor",
          type: "object",
          fields: [field({ name: "note", required: false })],
        }),
      ],
    });
    expect(out).toContain("vendor: { note?: string };");
  });

  it("falls back to unknown for a schema with no builder fields", () => {
    expect(emitOutputSchema({ name: "raw", fields: [] })).toBe("Record<string, unknown>");
  });

  it("emits an unmapped field type as unknown rather than guessing", () => {
    const out = emitOutputSchema({ name: "x", fields: [field({ name: "weird", type: "blob" })] });
    expect(out).toContain("weird: unknown;");
  });
});

describe("emitTableRow", () => {
  it("maps table column types", () => {
    const out = emitTableRow({
      id: "t1",
      name: "tickets",
      columns: [
        { name: "subject", type: "string", required: true },
        { name: "count", type: "number", required: false },
        { name: "meta", type: "json", required: false },
        { name: "open", type: "boolean", required: true },
        { name: "due", type: "date", required: false },
      ],
    });
    expect(out).toContain("subject: string;");
    expect(out).toContain("count?: number;");
    expect(out).toContain("meta?: unknown;");
    expect(out).toContain("open: boolean;");
    expect(out).toContain("due?: string;");
  });
});
