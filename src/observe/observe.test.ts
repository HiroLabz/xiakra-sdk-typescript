import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Client,
  continueTrace,
  extract,
  flush,
  init,
  inject,
  logFlow,
  observe,
  resetForTests,
  setEnvironment,
  step,
  trace,
  updateCurrentRun,
  updateCurrentStep,
} from "./index";
import { byName, startReceiver, type Receiver } from "./support";

let receiver: Receiver;

beforeEach(async () => {
  delete process.env.HIRO_OBSERVE_DISABLED;
  receiver = await startReceiver();
  expect(await init({ apiKey: "hiro_sk_test", baseUrl: receiver.baseUrl })).toBe(true);
});

afterEach(async () => {
  await resetForTests();
  await receiver.close();
  vi.restoreAllMocks();
});

describe("spans the app opens", () => {
  it("exports the outermost call as a run marked hiro.trace, with the key in the header", async () => {
    await observe(async (question: string) => {
      await step("lookup", { kind: "tool", input: { q: question }, costUsd: 0.0279 }, () => Promise.resolve("ok"));
      return "answer";
    }, { name: "answer_question" })("hi");
    const report = await flush();

    const run = byName(receiver.spans, "answer_question");
    const child = byName(receiver.spans, "lookup");
    expect(report).toMatchObject({ exported: 2, dropped: 0, ok: true });
    expect(run.attributes["hiro.trace"]).toBe(true);
    expect(run.attributes["input.value"]).toBe("hi");
    expect(run.attributes["output.value"]).toBe("answer");
    expect(child.parentSpanId).toBe(run.spanId);
    expect(child.traceId).toBe(run.traceId);
    expect(child.attributes["openinference.span.kind"]).toBe("TOOL");
    expect(child.attributes["hiro.cost_usd"]).toBe(0.0279);
    expect(child.attributes["hiro.trace"]).toBeUndefined();
    expect(receiver.authorizations[0]).toBe("Bearer hiro_sk_test");
  });

  it("keeps tags and metadata accumulating across update calls", async () => {
    trace("turn", { sessionId: "c_1", userId: "u_1" }, () => {
      updateCurrentRun({ tags: ["checkout"], metadata: { plan: "pro" } });
      step("work", { tags: ["a"] }, () => {
        updateCurrentStep({ tags: ["b", "a"], metadata: { x: 1 }, output: { done: true } });
        updateCurrentStep({ metadata: { y: 2 } });
        updateCurrentRun({ tags: ["checkout", "late"] });
      });
    });
    await flush();

    const run = byName(receiver.spans, "turn");
    const work = byName(receiver.spans, "work");
    expect(run.attributes["session.id"]).toBe("c_1");
    expect(run.attributes["user.id"]).toBe("u_1");
    expect(run.attributes["hiro.tags"]).toEqual(["checkout", "late"]);
    expect(JSON.parse(run.attributes["hiro.metadata"] as string)).toEqual({ plan: "pro" });
    expect(work.attributes["hiro.tags"]).toEqual(["a", "b"]);
    expect(JSON.parse(work.attributes["hiro.metadata"] as string)).toEqual({ x: 1, y: 2 });
    expect(work.attributes["openinference.span.kind"]).toBe("CHAIN");
  });

  it("stamps the environment, records the flow, and marks a failure", async () => {
    setEnvironment("staging");
    const failing = observe(() => {
      logFlow({ nodes: [{ id: "a" }], edges: [] });
      throw new Error("boom");
    }, { name: "failing" });
    expect(() => failing()).toThrow("boom");
    await flush();

    const run = byName(receiver.spans, "failing");
    expect(run.attributes["hiro.environment"]).toBe("staging");
    expect(JSON.parse(run.attributes["hiro.flow"] as string)).toEqual({ nodes: [{ id: "a" }], edges: [] });
    expect(run.status?.code).toBe(2);
    expect(run.events.map((event) => event.name)).toContain("exception");
  });

  it("wraps sync functions, promises and async generators", async () => {
    const sum = observe((a: number, b: number) => a + b, { name: "sum" });
    const stream = observe(async function* (n: number) {
      for (let i = 0; i < n; i += 1) yield await Promise.resolve(i);
    }, { name: "stream", kind: "model" });
    const lines = observe(function* () {
      yield "a";
      yield "b";
    }, { name: "lines" });
    expect(sum(1, 2)).toBe(3);
    const seen: number[] = [];
    for await (const item of stream(3)) seen.push(item);
    expect([...lines()]).toEqual(["a", "b"]);
    await flush();

    expect(seen).toEqual([0, 1, 2]);
    expect(byName(receiver.spans, "lines").attributes["hiro.trace"]).toBe(true);
    expect(byName(receiver.spans, "sum").attributes["input.value"]).toBe("[1,2]");
    expect(byName(receiver.spans, "sum").attributes["output.value"]).toBe("3");
    const streamed = byName(receiver.spans, "stream");
    expect(streamed.attributes["openinference.span.kind"]).toBe("LLM");
    expect(streamed.attributes["hiro.trace"]).toBeUndefined();
  });

  it("skips input and output when told to, and ignores an invalid cost or kind", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    observe(
      () => {
        updateCurrentStep({ costUsd: -1 });
        return "secret";
      },
      { name: "quiet", captureInput: false, captureOutput: false }
    )();
    step("odd", { kind: "nonsense" as never }, () => undefined);
    await flush();

    const quiet = byName(receiver.spans, "quiet");
    expect(quiet.attributes["input.value"]).toBeUndefined();
    expect(quiet.attributes["output.value"]).toBeUndefined();
    expect(quiet.attributes["hiro.cost_usd"]).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("builds a manual run and steps that outlive any callback", async () => {
    const client = new Client();
    const run = client.run("manual", { input: "q", tags: ["m"], sessionId: "s1" });
    const child = run.step("child", { kind: "retrieval", input: "x" });
    child.end({ output: "docs" });
    run.end({ output: "done" });
    run.end();
    await flush();

    expect(byName(receiver.spans, "manual").attributes["hiro.trace"]).toBe(true);
    expect(byName(receiver.spans, "manual").attributes["output.value"]).toBe("done");
    expect(byName(receiver.spans, "child").parentSpanId).toBe(byName(receiver.spans, "manual").spanId);
    expect(byName(receiver.spans, "child").attributes["openinference.span.kind"]).toBe("RETRIEVER");
  });
});

describe("traceparent", () => {
  it("injects the current step and continues a remote trace", async () => {
    let headers: Record<string, string> = {};
    trace("caller", () => {
      headers = inject();
    });
    expect(headers["traceparent"]).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);

    continueTrace(headers, () => step("callee", () => undefined));
    await flush();
    const caller = byName(receiver.spans, "caller");
    const callee = byName(receiver.spans, "callee");
    expect(callee.traceId).toBe(caller.traceId);
    expect(callee.parentSpanId).toBe(caller.spanId);
    expect(extract({ Other: "x" })).toBeUndefined();
    expect(extract({ TraceParent: "garbage" })).toBeUndefined();
  });
});
