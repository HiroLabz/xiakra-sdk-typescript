import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_LANG_HEADER,
  CLIENT_RUNTIME_HEADER,
  CLIENT_VERSION_HEADER,
  RUNTIME_NODE,
  SDK_VERSION,
  USER_AGENT_HEADER,
} from "./constants";
import { readEnv, versionHeaders } from "./runtime";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const PACKAGE_FILE = fileURLToPath(new URL("../package.json", import.meta.url));

describe("the version the SDK reports", () => {
  it("is the version the package publishes, so the two cannot drift", () => {
    const manifest = JSON.parse(readFileSync(PACKAGE_FILE, "utf-8")) as { version: string };
    expect(SDK_VERSION).toBe(manifest.version);
  });

  it("names the language, version and runtime on every request", () => {
    const headers = versionHeaders();
    expect(headers[CLIENT_LANG_HEADER]).toBe("js");
    expect(headers[CLIENT_VERSION_HEADER]).toBe(SDK_VERSION);
    expect(headers[CLIENT_RUNTIME_HEADER]).toBe(RUNTIME_NODE);
  });

  it("sends a User-Agent on a server, where fetch allows one", () => {
    expect(versionHeaders()[USER_AGENT_HEADER]).toContain(SDK_VERSION);
  });

  /** A forbidden header name in the browser: setting it costs a console warning per call. */
  it("sends no User-Agent where fetch would refuse it", () => {
    vi.stubGlobal("self", globalThis);
    expect(versionHeaders()[USER_AGENT_HEADER]).toBeUndefined();
    expect(versionHeaders()[CLIENT_VERSION_HEADER]).toBe(SDK_VERSION);
  });
});

/** 5f: `process` is undefined on Cloudflare Workers without `nodejs_compat`. */
describe("reading the environment", () => {
  it("answers with the variable when there is an environment", () => {
    vi.stubEnv("HIRO_API_KEY", "from-env");
    expect(readEnv("HIRO_API_KEY")).toBe("from-env");
  });

  it("answers undefined rather than throwing where `process` does not exist", () => {
    vi.stubGlobal("process", undefined);
    expect(readEnv("HIRO_API_KEY")).toBeUndefined();
  });

  it("still reports a runtime where `process` does not exist", () => {
    vi.stubGlobal("process", undefined);
    expect(versionHeaders()[CLIENT_RUNTIME_HEADER]).toBeDefined();
  });
});
