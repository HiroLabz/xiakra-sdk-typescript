import { trace as otel } from "@opentelemetry/api";
import { afterEach, describe, expect, it } from "vitest";
import { flush, init, observe, resetForTests, step, updateCurrentStep } from "./index";
import { byName, startReceiver, type Receiver } from "./support";

let receiver: Receiver;

async function start(options: Parameters<typeof init>[0] = {}): Promise<void> {
  delete process.env.HIRO_OBSERVE_DISABLED;
  receiver = await startReceiver();
  await init({ apiKey: "hiro_sk_test", baseUrl: receiver.baseUrl, ...options });
}

afterEach(async () => {
  await resetForTests();
  await receiver.close();
});

describe("content capture off", () => {
  it("strips every content attribute and marks the resource", async () => {
    await start({ captureContent: false });
    otel.getTracer("ai").startSpan("ai.generateText", {
      attributes: {
        "ai.prompt": "secret prompt",
        "ai.response.text": "secret reply",
        "ai.operationId": "ai.generateText",
        "gen_ai.request.model": "gpt-x",
        "llm.input_messages.0.message.content": "secret message",
      },
    }).end();
    const turn = observe(
      () => {
        updateCurrentStep({ output: "also secret" });
        throw new Error("quotes the prompt");
      },
      { name: "turn" }
    );
    expect(() => turn()).toThrow("quotes the prompt");
    await flush();

    const generated = byName(receiver.spans, "ai.generateText");
    expect(Object.keys(generated.attributes).sort()).toEqual(["ai.operationId", "gen_ai.request.model"]);
    expect(generated.resource["hiro.capture_content"]).toBe(false);
    const sent = byName(receiver.spans, "turn");
    expect(sent.attributes["input.value"]).toBeUndefined();
    expect(sent.attributes["output.value"]).toBeUndefined();
    expect(sent.attributes["hiro.trace"]).toBe(true);
    expect(sent.status?.message).toBeUndefined();
    const exception = sent.events.find((event) => event.name === "exception");
    expect(exception?.attributes["exception.type"]).toBe("Error");
    expect(exception?.attributes["exception.message"]).toBeUndefined();
    expect(exception?.attributes["exception.stacktrace"]).toBeUndefined();
  });

  it("leaves content and the resource flag alone when capture is on", async () => {
    await start();
    step("s", { input: "visible" }, () => undefined);
    await flush();
    expect(byName(receiver.spans, "s").attributes["input.value"]).toBe("visible");
    expect(byName(receiver.spans, "s").resource["hiro.capture_content"]).toBeUndefined();
  });
});

describe("what is exported", () => {
  it("drops spans that are not GenAI or observe's own", async () => {
    await start();
    otel.getTracer("http").startSpan("GET /health", { attributes: { "http.method": "GET" } }).end();
    otel.getTracer("db").startSpan("select", { attributes: { "db.system": "pg" } }).end();
    otel.getTracer("openai").startSpan("chat", { attributes: { "gen_ai.system": "openai" } }).end();
    await flush();
    expect(receiver.spans.map((span) => span.name)).toEqual(["chat"]);
  });
});

describe("anonymizer", () => {
  it("replaces named fields in attributes and inside JSON text, then runs the hook", async () => {
    const seen: string[] = [];
    await start({
      anonymizeFields: ["Email", "ssn"],
      anonymize: (key, value) => {
        seen.push(key);
        if (key === "drop.me") return undefined;
        if (key === "boom") throw new Error("hook failed");
        return typeof value === "string" ? value.replace("4111", "xxxx") : value;
      },
    });
    step("pii", { input: { email: "a@b.c", nested: [{ SSN: "123" }], note: "ok" }, metadata: { ssn: "1" } }, () => {
      updateCurrentStep({});
      otel.getActiveSpan()?.setAttributes({ email: "a@b.c", "drop.me": "x", boom: "y", card: "4111 1111" });
    });
    await flush();

    const span = byName(receiver.spans, "pii");
    expect(JSON.parse(span.attributes["input.value"] as string)).toEqual({
      email: "[redacted]",
      nested: [{ SSN: "[redacted]" }],
      note: "ok",
    });
    expect(span.attributes["email"]).toBe("[redacted]");
    expect(span.attributes["drop.me"]).toBeUndefined();
    expect(span.attributes["boom"]).toBe("[redacted]");
    expect(span.attributes["card"]).toBe("xxxx 1111");
    expect(JSON.parse(span.attributes["hiro.metadata"] as string)).toEqual({ ssn: "[redacted]" });
    expect(seen).toContain("input.value");
  });
});
