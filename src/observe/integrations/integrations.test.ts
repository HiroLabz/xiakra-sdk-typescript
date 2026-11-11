import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { OpenTelemetry } from "@ai-sdk/otel";
import { generateText } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import OpenAI from "openai";
import * as openaiModule from "openai";
import * as anthropicModule from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { attach, flush, init, instrumentAnthropic, instrumentOpenAI, resetForTests, step, vercelAiTelemetry } from "../index";
import { byName, startReceiver, type Receiver } from "../support";

let receiver: Receiver;
const closers: Array<() => Promise<void>> = [];

async function start(captureContent = true): Promise<void> {
  delete process.env.HIRO_OBSERVE_DISABLED;
  receiver = await startReceiver();
  await init({ apiKey: "hiro_sk_test", baseUrl: receiver.baseUrl, captureContent });
}

async function fakeProvider(reply: unknown): Promise<string> {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await resetForTests();
  await receiver.close();
  await Promise.all(closers.splice(0).map((close) => close()));
});

const model = () =>
  new MockLanguageModelV3({
    doGenerate: () => Promise.resolve({
      content: [{ type: "text", text: "the reply" }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 4, text: 4, reasoning: undefined },
      },
      warnings: [],
    }),
  });

describe("Vercel AI SDK", () => {
  it("sends its spans through the telemetry setting, with content when captured", async () => {
    await start();
    await generateText({ model: model(), prompt: "the question", telemetry: vercelAiTelemetry({ functionId: "demo", openTelemetry: OpenTelemetry }) });
    await flush();
    const call = receiver.spans.find((span) => span.name.startsWith("chat "));
    expect(call?.attributes["gen_ai.request.model"]).toBe("mock-model-id");
    expect(JSON.stringify(call?.attributes)).toContain("the question");
    expect(JSON.stringify(call?.attributes)).toContain("the reply");
    expect(receiver.spans.some((span) => span.name.startsWith("invoke_agent"))).toBe(true);
  });

  it("keeps prompts and replies inside the process when capture is off", async () => {
    await start(false);
    await generateText({ model: model(), prompt: "the question", telemetry: vercelAiTelemetry({ openTelemetry: OpenTelemetry }) });
    await flush();
    expect(receiver.spans.length).toBeGreaterThan(0);
    for (const span of receiver.spans) {
      expect(JSON.stringify(span.attributes)).not.toContain("the question");
      expect(JSON.stringify(span.attributes)).not.toContain("the reply");
      expect(span.resource["hiro.capture_content"]).toBe(false);
    }
  });
});

describe("OpenAI and Anthropic", () => {
  it("traces an OpenAI chat call as a model step under the run", async () => {
    await start();
    const base = await fakeProvider({
      id: "c1", object: "chat.completion", created: 1, model: "gpt-x",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "hello back" } }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    });
    expect(await instrumentOpenAI(openaiModule)).toBe(true);
    const client = new OpenAI({ apiKey: "k", baseURL: base });
    await step("turn", async () => {
      await client.chat.completions.create({ model: "gpt-x", messages: [{ role: "user", content: "hi there" }] });
    });
    await flush();
    const llm = receiver.spans.find((span) => span.attributes["openinference.span.kind"] === "LLM");
    expect(llm?.attributes["llm.model_name"]).toBe("gpt-x");
    expect(llm?.parentSpanId).toBe(byName(receiver.spans, "turn").spanId);
    expect(JSON.stringify(llm?.attributes)).toContain("hi there");
  });

  it("hides OpenAI message content with capture off", async () => {
    await start(false);
    const base = await fakeProvider({
      id: "c1", object: "chat.completion", created: 1, model: "gpt-x",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "hello back" } }],
    });
    await instrumentOpenAI(openaiModule);
    await new OpenAI({ apiKey: "k", baseURL: base }).chat.completions.create({ model: "gpt-x", messages: [{ role: "user", content: "hi there" }] });
    await flush();
    expect(receiver.spans.length).toBeGreaterThan(0);
    expect(JSON.stringify(receiver.spans)).not.toContain("hi there");
    expect(JSON.stringify(receiver.spans)).not.toContain("hello back");
  });

  it("traces an Anthropic messages call", async () => {
    await start();
    const base = await fakeProvider({
      id: "m1", type: "message", role: "assistant", model: "claude-x", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: "greetings" }], usage: { input_tokens: 3, output_tokens: 2 },
    });
    expect(await instrumentAnthropic(anthropicModule)).toBe(true);
    await new Anthropic({ apiKey: "k", baseURL: base }).messages.create({ model: "claude-x", max_tokens: 10, messages: [{ role: "user", content: "hi there" }] });
    await flush();
    const llm = receiver.spans.find((span) => span.attributes["openinference.span.kind"] === "LLM");
    expect(llm?.attributes["llm.model_name"]).toBe("claude-x");
  });
});

describe("file attachments", () => {
  it("reads a file from disk and names the upload after it", async () => {
    await start();
    const file = join(mkdtempSync(join(tmpdir(), "hiro-attach-")), "report.csv");
    writeFileSync(file, "a,b\n1,2\n");
    step("s", () => attach({ path: file }));
    step("t", () => attach({ path: join(tmpdir(), "does-not-exist-hiro") }));
    await flush();
    expect(receiver.uploads).toHaveLength(1);
    expect(receiver.uploads[0]?.fields.name).toBe("report.csv");
    expect(receiver.uploads[0]?.file?.type).toBe("text/csv");
  });
});
