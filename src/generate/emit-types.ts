/**
 * Manifest shapes to TypeScript source.
 *
 * The identifier rules are the load-bearing part: a slug that produces an
 * illegal identifier must fail loudly at generation time rather than emit a file
 * that routes calls to the wrong agent, or one that will not compile.
 */

import { GENERATED_MODULE_NAMES } from "../constants";
import type { ManifestField, ManifestSchema, ManifestTable } from "../types";

const KEYWORDS = [
  "await", "break", "case", "catch", "class", "const", "continue", "debugger",
  "default", "delete", "do", "else", "enum", "export", "extends", "false",
  "finally", "for", "function", "if", "implements", "import", "in", "instanceof",
  "interface", "let", "new", "null", "package", "private", "protected", "public",
  "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof",
  "var", "void", "while", "with", "yield",
];

/** Keywords plus every name the emitted module itself binds; either collides. */
const RESERVED: ReadonlySet<string> = new Set([
  ...KEYWORDS,
  ...GENERATED_MODULE_NAMES,
  "agent", "agents", "config", "raw",
]);

const FIELD_TYPES: Readonly<Record<string, string>> = {
  string: "string",
  number: "number",
  integer: "number",
  boolean: "boolean",
};

const COLUMN_TYPES: Readonly<Record<string, string>> = {
  string: "string",
  number: "number",
  boolean: "boolean",
  date: "string",
  json: "unknown",
};

const UNKNOWN_TYPE = "unknown";
const EMPTY_OBJECT_TYPE = "Record<string, unknown>";
const RESERVED_SUFFIX = "Agent";
const DIGIT_PREFIX = "agent";
const UNIQUE_SUFFIX_START = 2;
const INDENT = "  ";
const SPLIT_ON = /[^a-zA-Z0-9]+/;
const COMBINING_MARKS = /[\u0300-\u036f]/g;
const COMMENT_END = /\*\//g;
const COMMENT_END_ESCAPED = "*\\/";
const LINE_BREAKS = /[\r\n\u2028\u2029]+/g;
const SPACE = " ";

/**
 * Free text made safe to sit inside a `/** \u2026 *\/` block.
 *
 * A `description` is tenant-authored with no pattern and a 1024-character budget, and
 * `hiro generate` writes its output into the customer's repository \u2014 so a `*\/` in one
 * would close the comment and everything after it would be compiled as source.
 */
export function docText(value: string): string {
  return value.replace(COMMENT_END, COMMENT_END_ESCAPED).replace(LINE_BREAKS, SPACE).trim();
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** A slug's TypeScript property name; throws when the slug cannot make one. */
export function tsIdentifier(slug: string): string {
  const ascii = slug.normalize("NFD").replace(COMBINING_MARKS, "");
  const parts = ascii.split(SPLIT_ON).filter((part) => part !== "");
  const camel = parts
    .map((part, index) => (index === 0 ? part.toLowerCase() : capitalize(part.toLowerCase())))
    .join("");
  if (camel === "") {
    throw new Error(
      `The slug "${slug}" cannot be turned into a TypeScript identifier. Rename the agent in the console, then regenerate.`
    );
  }
  if (RESERVED.has(camel)) return `${camel}${RESERVED_SUFFIX}`;
  if (/^[0-9]/.test(camel)) return `${DIGIT_PREFIX}${camel}`;
  return camel;
}

export function pascalCase(slug: string): string {
  return capitalize(tsIdentifier(slug));
}

/**
 * Every type name one generated module binds, handed out to one owner each.
 *
 * Pascal-casing throws away the boundary between a slug and a schema name, so
 * `support` with `bot-reply` and `support-bot` with `reply` both ask for
 * `SupportBotReply`. Declaring that interface twice is not an error in TypeScript —
 * the two declarations merge — so nothing fails where the mistake is: both agents end
 * up typed as the union of two schemas, and reading a field neither agent returns
 * compiles clean. Row types collapse the same way.
 */
export class TypeNames {
  private readonly taken = new Set<string>();

  /** `candidate` while it is free, then the next unused numbered form of it. */
  take(candidate: string): string {
    let name = candidate;
    let ordinal = UNIQUE_SUFFIX_START;
    while (this.taken.has(name)) {
      name = `${candidate}${ordinal}`;
      ordinal += 1;
    }
    this.taken.add(name);
    return name;
  }
}

function fieldType(field: ManifestField): string {
  if (field.type === "enum") {
    if (field.enum_values.length === 0) return "string";
    return field.enum_values.map((value) => JSON.stringify(value)).join(" | ");
  }
  if (field.type === "object") {
    if (field.fields.length === 0) return EMPTY_OBJECT_TYPE;
    const inner = field.fields.map(inlineMember).join("; ");
    return `{ ${inner} }`;
  }
  return FIELD_TYPES[field.type] ?? UNKNOWN_TYPE;
}

function suffix(field: ManifestField): string {
  return field.repeated ? "[]" : "";
}

function optional(required: boolean): string {
  return required ? "" : "?";
}

function inlineMember(field: ManifestField): string {
  return `${field.name}${optional(field.required)}: ${fieldType(field)}${suffix(field)}`;
}

function member(field: ManifestField): string {
  return `${INDENT}${inlineMember(field)};`;
}

/** The TypeScript type literal for one entry in an agent's output-schema registry. */
export function emitOutputSchema(schema: ManifestSchema): string {
  if (schema.fields.length === 0) return EMPTY_OBJECT_TYPE;
  return `{\n${schema.fields.map(member).join("\n")}\n}`;
}

/** The TypeScript type literal for one row of an agent-owned table. */
export function emitTableRow(table: ManifestTable): string {
  const columns = table.columns.map(
    (column) =>
      `${INDENT}${column.name}${optional(column.required)}: ${COLUMN_TYPES[column.type] ?? UNKNOWN_TYPE};`
  );
  if (columns.length === 0) return EMPTY_OBJECT_TYPE;
  return `{\n${columns.join("\n")}\n}`;
}
