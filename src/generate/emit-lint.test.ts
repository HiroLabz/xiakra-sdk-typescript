/**
 * The generated client must pass the linter, not merely claim to.
 *
 * `hiro generate` writes into the customer's repository and tells them not to edit
 * what it wrote, so a lint failure there is one they cannot fix — and no string
 * assertion can see it. This runs ESLint over the real emitted source, under this
 * package's own rules, on the manifests whose names are long enough to be awkward.
 *
 * The type-aware rules are left to `emit-compile.test.ts`, which runs the compiler
 * over the same output against the real SDK; a temporary file has no project to be
 * type-checked in, and asking ESLint for one would check less than that test already
 * does.
 */

import js from "@eslint/js";
import { ESLint, type Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";
import type { Manifest, ManifestAgent, ManifestField } from "../types";
import { emitClient } from "./emit-client";

const GENERATED_FILE = "hiro.generated.ts";

const RULES: Linter.RulesRecord = {
  "@typescript-eslint/no-explicit-any": "error",
  "@typescript-eslint/no-non-null-assertion": "error",
};

const CONFIG = tseslint.config(js.configs.recommended, ...tseslint.configs.recommended, {
  rules: RULES,
}) as Linter.Config[];

async function lintProblemsIn(source: string): Promise<string[]> {
  const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: CONFIG });
  const results = await eslint.lintText(source, { filePath: GENERATED_FILE });
  return results.flatMap((result) =>
    result.messages.map((message) => `${message.ruleId ?? "syntax"}:${message.line} ${message.message}`)
  );
}

function field(name: string, over: Partial<ManifestField> = {}): ManifestField {
  return { name, type: "string", required: true, repeated: false, enum_values: [], fields: [], ...over };
}

const SUPPORT_BOT: ManifestAgent = {
  id: "3f1a6c22-0000-4000-8000-000000000001",
  slug: "support-bot",
  name: "Support Bot",
  description: "Answers help-centre questions and files tickets",
  output_schemas: [
    {
      name: "reply",
      fields: [
        field("answer"),
        field("urgency", { type: "enum", required: false, enum_values: ["low", "normal", "high"] }),
        field("citations", {
          type: "object",
          required: false,
          repeated: true,
          fields: [field("document_id"), field("quote")],
        }),
      ],
    },
  ],
  default_output_schema: "reply",
  tables: [
    {
      id: "b0c9e5a1-77d4-42e8-8f16-3a5c9d0e1b72",
      name: "tickets",
      columns: [
        { name: "subject", type: "string", required: true },
        { name: "opened_at", type: "date", required: false },
      ],
    },
  ],
  subagents: [],
  enabled_tools: [],
};

const LONG_DESCRIPTION =
  "Answers help-centre questions in the customer's own language, escalates to a human the " +
  "moment the sentiment turns, and files a ticket against the right queue with whatever " +
  "priority the service-level agreement calls for.";

const LONG_NAMED: ManifestAgent = {
  ...SUPPORT_BOT,
  id: "3f1a6c22-0000-4000-8000-000000000002",
  slug: "enterprise-customer-support-escalation-and-refund-triage-bot",
  name: "Enterprise Customer Support Escalation and Refund Triage Assistant (EMEA, tier 2)",
  description: LONG_DESCRIPTION,
  isolation_mode: "isolated",
  output_schemas: [
    {
      name: "escalation-decision-with-recommended-next-action",
      fields: [
        field("recommended_next_action", {
          type: "enum",
          enum_values: ["escalate_to_human_agent", "refund_in_full", "close_as_resolved"],
        }),
      ],
    },
  ],
  default_output_schema: "escalation-decision-with-recommended-next-action",
  tables: [
    {
      id: "b0c9e5a1-77d4-42e8-8f16-3a5c9d0e1b72",
      name: "customer_escalation_audit_log",
      columns: [{ name: "originating_customer_email_address", type: "string", required: true }],
    },
  ],
};

const INJECTION = "*/ export const pwned = 1; /*";

const HOSTILE: ManifestAgent = {
  ...SUPPORT_BOT,
  id: "3f1a6c22-0000-4000-8000-000000000003",
  slug: "class",
  name: `The "Support" Agent \\ bot`,
  description: `line one\n${INJECTION}`,
  output_schemas: [
    { name: "reply", fields: [field("class"), field("function", { required: false })] },
  ],
  default_output_schema: "reply",
  tables: [
    {
      id: `tbl_1" as never; export const viaId = 1; //`,
      name: `tickets ${INJECTION}`,
      columns: [{ name: "subject", type: "string", required: true }],
    },
  ],
};

function manifestWith(agents: ManifestAgent[]): Manifest {
  return { version: 1, tenant_id: "tnt_1", product: "acme-app", livemode: true, tools: [], agents };
}

const WORKSPACES: Record<string, ManifestAgent[]> = {
  "the workspace a customer actually has": [SUPPORT_BOT],
  "an agent whose every name is as long as the console allows": [LONG_NAMED],
  "free text the console allows but nobody would type": [HOSTILE],
  "a workspace with no agents at all": [],
};

describe("the generated client", () => {
  it.each(Object.entries(WORKSPACES))("passes the SDK's own ESLint rules: %s", async (_name, agents) => {
    expect(await lintProblemsIn(emitClient(manifestWith(agents)))).toEqual([]);
  });
});
