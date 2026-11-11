import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attach,
  disable,
  enable,
  flush,
  init,
  observe,
  resetForTests,
  step,
  trace,
  vercelAiTelemetry,
} from "./index";
import { startReceiver, type Receiver } from "./support";

let receiver: Receiver | undefined;
const ENV_KEYS = ["HIRO_OBSERVE_DISABLED", "HIRO_OBSERVE_KEY", "HIRO_API_BASE"] as const;

async function start(options: Parameters<typeof init>[0] = {}): Promise<boolean> {
  receiver = await startReceiver();
  return init({ apiKey: "hiro_sk_test", baseUrl: receiver.baseUrl, ...options });
}

afterEach(async () => {
  await resetForTests();
  await receiver?.close();
  receiver = undefined;
  for (const key of ENV_KEYS) delete process.env[key];
  vi.restoreAllMocks();
});

describe("flush report", () => {
  it("counts what was exported and is ok", async () => {
    await start();
    step("a", () => undefined);
    step("b", () => undefined);
    expect(await flush()).toEqual({ exported: 2, dropped: 0, timedOut: false, ok: true });
    expect(await flush()).toEqual({ exported: 0, dropped: 0, timedOut: false, ok: true });
  });

  it("counts spans a failed export lost", async () => {
    await start();
    receiver?.respondWith({ status: 400 });
    step("a", () => undefined);
    const report = await flush();
    expect(report).toMatchObject({ exported: 0, dropped: 1, ok: false });
  });

  it("reports spans the server refused through partialSuccess", async () => {
    await start();
    receiver?.respondWith({ status: 200, body: { partialSuccess: { rejectedSpans: 1, errorMessage: "no agent" } } });
    step("a", () => undefined);
    step("b", () => undefined);
    const report = await flush();
    expect(report).toMatchObject({ exported: 1, dropped: 1, rejection: "no agent", ok: false });
  });

  it("is empty and ok when tracing never started", async () => {
    expect(await flush()).toEqual({ exported: 0, dropped: 0, timedOut: false, ok: true });
  });
});

describe("switching off", () => {
  it("HIRO_OBSERVE_DISABLED keeps init off and every call a plain call", async () => {
    process.env.HIRO_OBSERVE_DISABLED = "1";
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    expect(await start()).toBe(false);
    expect(observe((x: number) => x + 1)(1)).toBe(2);
    expect(await step("s", () => Promise.resolve("v"))).toBe("v");
    expect(attach("x")).toBe(false);
    expect(receiver?.spans).toEqual([]);
  });

  it("disable() stops spans from now on and enable() brings them back", async () => {
    await start();
    disable();
    step("off", () => undefined);
    enable();
    step("on", () => undefined);
    await flush();
    expect(receiver?.spans.map((span) => span.name)).toEqual(["on"]);
    expect(vercelAiTelemetry().isEnabled).toBe(true);
    disable();
    expect(vercelAiTelemetry()).toEqual({ isEnabled: false });
  });

  it("warns once and resolves false with no key, a bad base or no base", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await init({ baseUrl: "http://127.0.0.1:1" })).toBe(false);
    expect(await init({ apiKey: "k", baseUrl: "ftp://x" })).toBe(false);
    expect(await init({ apiKey: "k" })).toBe(false);
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
      expect.stringContaining("HIRO_OBSERVE_KEY is not set"),
      expect.stringContaining("not an http:// or https:// URL"),
      expect.stringContaining("No API host"),
    ]);
    step("noop", () => undefined);
  });

  it("reads the key from the environment", async () => {
    receiver = await startReceiver();
    process.env.HIRO_OBSERVE_KEY = "env_key";
    process.env.HIRO_API_BASE = receiver.baseUrl;
    expect(await init()).toBe(true);
    step("s", () => undefined);
    await flush();
    expect(receiver.authorizations[0]).toBe("Bearer env_key");
  });
});

describe("attachments", () => {
  it("uploads text and bytes against the current step and waits in flush", async () => {
    await start();
    trace("turn", () => {
      step("s", (handle) => {
        expect(attach("hello", { name: "note.txt" })).toBe(true);
        expect(handle.attach(new Uint8Array([1, 2, 3]), { name: "blob", mime: "image/png", agentId: "agent-1" })).toBe(true);
      });
    });
    const report = await flush();
    expect(report.ok).toBe(true);
    const [text, bytes] = [receiver?.uploads[0], receiver?.uploads[1]].sort((a, b) =>
      (a?.fields.name ?? "").localeCompare(b?.fields.name ?? "") * -1
    );
    expect(text?.fields.name).toBe("note.txt");
    expect(text?.fields.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(text?.fields.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(text?.file?.type).toBe("text/plain");
    expect(new TextDecoder().decode(text?.file?.bytes)).toBe("hello");
    expect(bytes?.fields.agent_id).toBe("agent-1");
    expect(bytes?.file?.type).toBe("image/png");
    expect(bytes?.authorization).toBe("Bearer hiro_sk_test");
  });

  it("sends nothing with capture off, outside a step, or over 5 MB", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await start();
    expect(attach("outside")).toBe(false);
    step("s", () => {
      attach(new Uint8Array(5_000_001));
      attach("");
    });
    await flush();
    expect(receiver?.uploads).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(3);

    await resetForTests();
    await receiver?.close();
    await start({ captureContent: false });
    step("s", () => expect(attach("x")).toBe(false));
    await flush();
    expect(receiver?.uploads).toEqual([]);
  });
});
