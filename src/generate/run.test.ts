import { describe, expect, it, vi } from "vitest";
import type { Manifest } from "../types";
import { parseArgs, runGenerate, type GenerateIo } from "./run";

const manifest: Manifest = {
  version: 1,
  tenant_id: "tnt_1",
  product: "acme-app",
  livemode: true,
  tools: [],
  agents: [
    {
      id: "agent_1",
      slug: "support-bot",
      name: "Support Agent",
      output_schemas: [],
      default_output_schema: null,
      tables: [],
      subagents: [],
      enabled_tools: [],
    },
  ],
};

function io(overrides: Partial<GenerateIo> = {}): GenerateIo {
  return {
    fetchManifest: vi.fn().mockResolvedValue(manifest),
    read: vi.fn().mockResolvedValue(""),
    write: vi.fn().mockResolvedValue(undefined),
    log: vi.fn(),
    ...overrides,
  };
}

describe("parseArgs", () => {
  it("defaults the output path", () => {
    expect(parseArgs(["generate"])).toEqual({
      command: "generate",
      out: "src/hiro.generated.ts",
      check: false,
    });
  });

  it("reads --out and --check", () => {
    expect(parseArgs(["generate", "--check", "--out", "lib/hiro.ts"])).toEqual({
      command: "generate",
      out: "lib/hiro.ts",
      check: true,
    });
  });

  it("rejects --out with no value rather than writing to undefined", () => {
    expect(() => parseArgs(["generate", "--out"])).toThrow(/--out/);
  });
});

describe("runGenerate", () => {
  it("writes the emitted client and reports success", async () => {
    const deps = io();
    const code = await runGenerate(["generate"], deps);
    expect(code).toBe(0);
    expect(deps.write).toHaveBeenCalledOnce();
    const [path, source] = vi.mocked(deps.write).mock.calls[0] as [string, string];
    expect(path).toBe("src/hiro.generated.ts");
    expect(source).toContain("export const supportBot");
  });

  it("passes --check when the committed client already matches", async () => {
    const deps = io();
    const written = await runGenerate(["generate"], deps);
    expect(written).toBe(0);
    const [, source] = vi.mocked(deps.write).mock.calls[0] as [string, string];

    const checker = io({ read: vi.fn().mockResolvedValue(source) });
    expect(await runGenerate(["generate", "--check"], checker)).toBe(0);
    expect(checker.write).not.toHaveBeenCalled();
  });

  it("fails --check when the committed client is stale", async () => {
    const deps = io({ read: vi.fn().mockResolvedValue("// something older") });
    expect(await runGenerate(["generate", "--check"], deps)).toBe(1);
    expect(deps.write).not.toHaveBeenCalled();
  });

  it("refuses an unknown command with a usage exit code", async () => {
    expect(await runGenerate(["explode"], io())).toBe(2);
  });

  it("reports a colliding workspace instead of writing a broken client", async () => {
    const colliding: Manifest = {
      ...manifest,
      agents: [
        { ...manifest.agents[0]!, slug: "my-bot", id: "a" },
        { ...manifest.agents[0]!, slug: "my_bot", id: "b" },
      ],
    };
    const deps = io({ fetchManifest: vi.fn().mockResolvedValue(colliding) });
    expect(await runGenerate(["generate"], deps)).toBe(1);
    expect(deps.write).not.toHaveBeenCalled();
    expect(vi.mocked(deps.log).mock.calls.flat().join(" ")).toContain("myBot");
  });
});
