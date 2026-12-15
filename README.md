# @hiro-ai/sdk — TypeScript SDK

A typed client for your Hiro workspace's agents, plus `hiro generate`, which writes a
module with one handle per agent so an editor (or an AI coding tool) can see which
agents exist and what they return without a network call.

```bash
npm install @hiro-ai/sdk
export HIRO_API_KEY=hiro_sk_...
npx hiro generate --out src/hiro.generated.ts
```

```ts
import { hiro } from "./hiro.generated";

const answer = await hiro.supportBot.ask("do you ship to Canada?", { user: "u_123" });
if (answer !== null) {                  // null when the run paused for human input
  console.log(answer.answer);
}
```

Every handle carries the agent's **id**; the slug only ever names the TypeScript
property, so renaming an agent in the console never silently retargets a call. Commit
the generated file — it is what makes the agent surface reviewable in a diff.

## Building agents from your coding agent

One command registers this workspace's MCP server with whichever coding agents you have
installed — **Claude Code**, **Cursor**, **Codex**, **VS Code**, **opencode**,
**Windsurf** — so you can build Hiro agents from inside the editor you are already in:

```bash
export HIRO_API_KEY=hiro_sk_...            # needs the mcp:control:write scope to author
uvx --from hiro-ai hiro mcp configure      # requires uv; installs nothing into your project
```

The installer currently ships in the Python distribution only, and it writes editor config
rather than anything JavaScript, so `uvx` is the supported route from a JS project too —
`npx hiro mcp configure` is not wired up yet. The server it registers is the same one
regardless, and `hiro_scaffold_client` emits **TypeScript** on request:

```ts
const scaffold = await hiro.raw.post("/v1/mcp", { /* … */ });   // or just ask your editor
```

In your editor: *"create a Hiro agent that triages support email, then wire it into this
repo."* New agents are created as **drafts** — nothing serves traffic until you publish it.

> `configure` writes your API key into each host's config file and prints every file it
> touched. Those files are secrets: do not commit them.

## Test your agent: `hiro test`

Write conversation tests as `.agenttest.yaml` files next to your code and run them from your
machine or CI. Hiro judges every reply (text checks, tool checks, an AI reviewer, an AI customer
for multi-turn chats) and shows each run in the agent's Quality > Conversation tests page.

```yaml
# tests/greets.agenttest.yaml
test: Greets a new customer and offers help
steps:
  - say: Hi there!
  - check:
      mentions: help
      critic: Explains what it can help with in a friendly way
  - customer: A shopper who wants to exchange shoes for a bigger size
    turns: 2
repeat: 3
must_pass: 2
```

```bash
export HIRO_API_KEY=...                       # a key that may manage agents
hiro test run tests/ --agent <agent-id>      # a hosted agent: Hiro runs it
hiro test run tests/ --agent <agent-id> --driver openai --url http://localhost:8000/v1
hiro test run tests/ --agent <agent-id> --driver http --url https://my-agent.test/chat --reply-field data.reply
hiro test run tests/ --agent <agent-id> --driver command --command "node my-agent.js"
hiro test validate tests/ --agent <agent-id>
```

- `--driver openai | http | command` drives an agent that runs outside Hiro: the CLI sends each
  message to it and posts the reply back, and Hiro never calls your agent itself. Each request
  carries `traceparent` and `OATP-Test-Run` headers (`HIRO_TEST_RUN` for a command).
- Tool checks need the agent to report its calls (`tool_calls` in the reply); otherwise they are
  reported as "not checked", never passed.
- A file's `test:` name is its identity: running again updates that test instead of adding one.
- `--junit FILE` and `--ctrf FILE` write reports for CI. Exit code 0 when every test passed
  (flaky counts as passing), 1 when one failed, 2 for a usage or file problem.

The same routes are typed on the agent handle as `agentTests`, for running tests from your own
code:

```ts
const tests = client.agent(agentId).agentTests;
const checked = await tests.validate(source); // { valid, errors, spec }
const test = await tests.create(source); // or tests.update(test.id, source)

let run = await tests.run(test.id, { trials: 1 }); // hosted: Hiro drives the agent
while (run.status === "queued" || run.status === "running") {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  run = await tests.getRun(run.id);
}

let step = await tests.startExternalRun(test.id); // your agent, outside Hiro
while (step.next) {
  const { trial, attempt, turn, messages } = step.next;
  const reply = await myAgent(messages);
  step = await tests.answerTurn(step.run.id, { trial, attempt, turn, reply, tool_calls: null });
}
```

`runAll({ tag })`, `runs(testId)`, `draft({ from: "describe", text })`, `publishCheck()`,
`tools()`, `reviewer()` and `overrule(runId, { trial, check, right })` cover the rest.

## Agent spec: export, import, validate

Every agent can be written out as one versioned document, `apiVersion: hiro.ai/v1`, in YAML
or JSON. The same format is used for import and for Marketplace listings, and it never
carries a credential. The full reference is at https://docs.hiro.ai/reference/agent-spec/.

```ts
const exported = await client.agent("<agent id>").spec.get({ format: "yaml" });
const checked = await client.agentSpecs.validate(exported.document);
const imported = await client.agentSpecs.importSpec(exported.document, {
  includeSampleDocuments: false,
});
```

`agent.spec.diff(document)` previews a draft change and `agent.spec.saveDraft(document)`
stages it. An agent bought on the Marketplace answers 403 `agent_sealed`.

## Generating

`hiro generate` reads your workspace manifest and emits one module: an output interface
per agent's `output_schema`, a row interface per agent-owned table, a handle per agent,
and a `hiro` root that collects them. Re-run it after changing an agent's schema and
every call site that no longer matches stops compiling.

```bash
npx hiro generate                       # writes src/hiro.generated.ts
npx hiro generate --out src/api.ts      # somewhere else
npx hiro generate --check               # CI: non-zero when the file is stale
```

## Runtime

```ts
import { createClient } from "@hiro-ai/sdk";

const client = createClient();          // HIRO_API_KEY, HIRO_API_BASE, HIRO_PRODUCT
const agent = client.agent("3f1a6c22-0f4e-4b5a-9c3d-2e6f8a1b4c5d");

await agent.ask("hi");                  // the structured output, or null if paused
await agent.run("hi");                  // the whole envelope, including the ids
await agent.resume({ conversation: "c_1", thread: "t_1" }, "yes");

await agent.knowledge.search("refunds");
await agent.runs.list({ limit: 25, offset: 50 });   // every collection pages
await agent.tables.rows("tbl_1").insert({ subject: "Damaged" });
await agent.memory.add("prefers email", { user: "u_123" });  // your own id, not a Hiro row id
```

### Capabilities

An agent carries two capability lists, and they are *not* interchangeable:
`enabled_modules` holds MODULE keys and picks how a turn is routed, `enabled_tools`
holds TOOL keys and picks what that turn can call. Each has its own catalog.

```ts
await client.catalog.modules();         // assignable as enabled_modules
await client.catalog.tools();           // assignable as enabled_tools

await agent.capabilities.get();         // { modules: [...], tools: [...] }
await agent.capabilities.set({ modules: ["summarize"] });   // tools left untouched
await agent.capabilities.set({ tools: [NO_TOOLS_KEY] });    // grant no tools at all

await agent.runtimeManifest("draft");   // what a release actually resolves to
```

`capabilities.set` takes one options object on purpose. An omitted list is never sent,
because `enabled_tools: []` does not mean "no tools" — it means *every* tool.

`client.isolatedAgent(id)` is the same handle for an agent that partitions data per end
user: the compiler requires `{ user }` on every run, and the runtime refuses a call that
arrives without one anyway.

Anything the facade does not name is still reachable and still typed:

```ts
await client.raw.get("/v1/agents?limit=100");
await client.raw.post("/v1/agents", { name: "Refund Bot" });
```

## Retries and idempotency keys

Transient failures (429, 500, 502, 503, 504 and connection resets) are retried with
backoff, honouring `Retry-After`, but only where a repeat cannot run twice: a read, or a
write to a route that replays the stored result for a repeated `Idempotency-Key` (the API
answers 409 while the first request is still running). The SDK sends the header on every
route that reads it:

| Route | SDK call | Key added for you, and retried | Your own `idempotencyKey` |
| --- | --- | --- | --- |
| `POST /v1/agent/invoke` | `run()`, `ask()` | yes | yes |
| `POST /v1/agent/resume` | `resume()` | yes | yes |
| `POST /v1/agents/{id}/workflow/execute` | `agent.workflow.execute()` | yes | yes |
| `POST /v1/documents/extract` | `agent.knowledge.extract()` | yes | no |
| `POST /v1/agent/stream` | `stream()` | no | yes |
| `POST /v1/chat/completions` | none (use an OpenAI client) | no | no |

On the first four the SDK makes up one key per call and re-sends the same one on every
retry, so a lost response cannot run or bill twice. A stream is a single attempt and is
never retried: pass your own `idempotencyKey` and, if you repeat the call, the API streams
back only the stored `status`, `result` and `done` frames (no `token` frames), or answers
409 while the first is still running.

```ts
await agent.resume(target, "yes", { idempotencyKey: "order-4471-approve" });
await agent.workflow.execute({ message: "go" }, { idempotencyKey: "nightly-2026-11-10" });
for await (const frame of agent.stream("hi", { user: "u_1", idempotencyKey: "turn-9" })) { … }
```

A run with `store: false` cannot carry a key (the API answers 422): the SDK adds none and
therefore never retries it, but a key you pass yourself is still sent so the mistake is
loud.

## Streaming

`stream()` yields the API's own named SSE frames: `status`, `token`, `thinking`, `tool`,
`needs_input`, `result`, `error` and `done`, plus `reasoning` (signed-in console sessions
only) and `suggestions` (after `result`, sometimes). A stream starts with `status` and
always ends with `done`. The frame type is a union you can narrow on `event`, but the
frame name is read off the wire unchecked: a frame the API adds later reaches your loop
as an unknown `event`, not as a type error, so keep a branch that ignores names you do
not know. A failure mid-stream arrives as an `error` frame (`code`, `message`) rather than
a thrown error, and a stream is never retried automatically.

```ts
for await (const frame of agent.stream("where is order #4471?", { user: "u_123" })) {
  if (frame.event === "token") process.stdout.write(frame.data.text);
  else if (frame.event === "tool") console.log(`[${frame.data.name}]`);
  else if (frame.event === "needs_input") console.log(frame.data.question);
  else if (frame.event === "error") console.error(frame.data.code, frame.data.message);
  else if (frame.event === "result") console.log("\n" + frame.data.message);
}
```

## Stop, regenerate, edit and switch answers

The chat controls a user expects from a chat window. None of them is a new way to run
the agent: a regenerate or an edit moves the conversation onto a new branch and then
runs the ordinary `run()` or `stream()` on it, so every run option keeps its meaning.
Pass the same `user` you run with; a browser or public key must always name the end user.

```ts
const user = "u_123";

// 1. Stop a stream part way. The status frame carries the run id; stop() asks the server
//    to end the run, and the stream still finishes with a "result" frame whose status is
//    "stopped" and whose message is the partial answer, then "done".
const stream = agent.stream("Write a long summary of our refund policy.", { user });
let received = "";
let stopped = false;
for await (const frame of stream) {
  if (frame.event === "token") {
    received += frame.data.text;
    if (received.length > 200 && !stopped) {
      await stream.stop();
      stopped = true;
    }
  }
  if (frame.event === "result") console.log("status:", frame.data.status); // "stopped"
}
console.log(stream.runId, stream.result?.message);
// Elsewhere, holding only the run id: await agent.stopStream(runId)

// 2. Ask, then read the conversation back: only the active branch, each turn listing
//    its alternatives in sibling_ids.
const first = await agent.run("Where is order #4471?", { user });
const conversation = first.conversation_id!;
const messages = await agent.conversations.messages(conversation);
const reply = messages[messages.length - 1]!;
const question = messages[messages.length - 2]!;

// 3. Regenerate: a new answer to the same question, kept as a sibling of the old one.
const again = await agent.regenerate(conversation, reply.id, { user });

// 4. Edit: replace the question and answer the new wording.
const edited = await agent.edit(conversation, question.id, "Where is order #4472?", { user });

// 5. Switch: show an earlier alternative of the question.
const turn = (await agent.conversations.messages(conversation)).at(-2)!;
console.log(`${turn.sibling_index + 1} of ${turn.sibling_count}`);
const branch = await agent.conversations.switch(conversation, turn.sibling_ids[0]!, { user });
for (const message of branch.messages) console.log(message.role, message.status, message.content);
```

`regenerateStream()` and `editStream()` return the same stoppable stream as `stream()`;
the fork is sent when it is first read. `agent.conversations.regenerate()` and `.edit()`
perform only the fork and return the question to run (`message`, `conversation_id`), for
a caller that runs it itself; the same four calls are on `client.conversations`. A
streamed answer's `result` frame may carry `citation_check`, and its `message` and
`citations` are then the corrected ones.

## Timeouts and cancellation

Every call takes `timeoutMs` and `signal`. The two are composed, never traded off: a
component that unmounts cancels its request, and the timeout still guards a server that
never answers.

```ts
await client.documents.extract({ file, schema: "invoice" }, { timeoutMs: 90_000 });
await agent.run("hi", { signal: request.signal });     // cancel-on-unmount, Next.js
await client.raw.get("/v1/fleet/health", { timeoutMs: 2_000 });
```

On a stream, `timeoutMs` is an **idle** timeout — the gap between frames, not the length
of the run, because an agent may legitimately stream for minutes.

```ts
for await (const frame of agent.stream("...", { timeoutMs: 30_000, signal })) { … }
```

A cancelled call raises `AbortError` and a timed-out one `TimeoutError`, so a user who
navigated away is never logged as a latency problem.

## Webhooks

`constructEvent` checks the signature in constant time *and* rejects a delivery older
than the tolerance — replay protection is not optional, so it is not a separate call. It
is built on Web Crypto rather than `node:crypto`, so it runs unchanged on Vercel Edge,
Cloudflare Workers, Deno and Bun.

```ts
import { constructEvent, SignatureVerificationError } from "@hiro-ai/sdk";

export async function POST(request: Request) {
  const payload = await request.text();
  try {
    const event = await constructEvent(
      payload,
      request.headers.get("x-hiro-signature") ?? "",
      request.headers.get("x-hiro-timestamp") ?? "",
      process.env.HIRO_WEBHOOK_SECRET!
    );
    return Response.json({ received: event });
  } catch (error) {
    if (error instanceof SignatureVerificationError) return new Response(null, { status: 400 });
    throw error;
  }
}
```

Verify against the **raw** body. Parsing and re-serialising the JSON first changes the
bytes that were signed, and every delivery then fails.

A delivery is a `POST` over HTTPS with `X-Hiro-Signature: sha256=<hex>` (HMAC-SHA256 of
`<timestamp>.<raw body>`) and `X-Hiro-Timestamp` (Unix seconds). The body is
`{ id, event_type, payload, livemode }`, and `constructEvent` returns it parsed. Answer 2xx
within 5 seconds to accept it; anything else is retried, no sooner than 1, 2, 4, then 8
minutes after the last failure, five attempts in all, after which Hiro gives up on that
event. Dedupe on `id`, because a retry carries the same one.

## Errors

Every non-2xx response raises a subclass of `HiroError` carrying the API's own `status`,
`code` and `message` — the message is written to say what to do next, so it is preserved
verbatim rather than replaced with a generic status text. Beside them travel `details`
(which field a 422 rejected), `requestId` (`x-request-id`, the string support looks a
call up by) and `retryAfterSeconds`.

```ts
import { HiroError, RateLimitError, ValidationError } from "@hiro-ai/sdk";

try {
  await agent.ask("hi");
} catch (error) {
  if (error instanceof RateLimitError) await retryLater(error.retryAfterSeconds);
  else if (error instanceof ValidationError) console.error(error.details);
  else if (error instanceof HiroError) console.error(error.toString());  // status, code, request id
  else throw error;
}
```

`toString()` is what to report: `NotFoundError [404 not_found request req_abc]: No such agent.`
`requestId` is `undefined` against a deployment that sends no such header.

| Class | Status |
| --- | --- |
| `AuthError` | 401, 403 |
| `PaymentRequiredError` | 402 |
| `NotFoundError` | 404 |
| `ValidationError` | 422 |
| `IsolationError` | 422, raised locally when an isolated agent is run with no end user |
| `RateLimitError` | 429 |
| `TimeoutError` | none — the SDK's own clock ran out |
| `AbortError` | none — the caller's `signal` fired |
| `HiroError` | anything else |

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `HIRO_API_KEY` | — | required |
| `HIRO_API_BASE` | none: required | API root. There is no default host; `createClient` and `hiro test` refuse to start without one, so a key is never sent to a host you did not name. |
| `HIRO_PRODUCT` | `hiro-console` | product slug the key is issued for |

A secret key (`hiro_sk_…`) is refused when the client is constructed in a browser —
anyone can read it out of your bundle. Use a publishable key (`hiro_pk_…`) client-side
and keep the secret one on your server.

The key is held on `client.config` as a non-enumerable accessor: `console.log(client)`, `util.inspect`, `JSON.stringify` and `%o` never print it, and it is sent only in the `Authorization` header.

## Governance

Workspace-wide groups for oversight. They need an API key with the matching permissions.

```ts
await client.receipts.list({ agentId, outcome: "denied" }); // what agents did
await client.agent(agentId).runs.receipts(runId); // receipts for one run
const csv = await client.receipts.export({ since: "2026-01-01" }); // CSV text

await client.approvals.list({ status: "pending" }); // the approval inbox
await client.approvals.decide(approvalId, "edit", { editedAction: { name: "send", args: {} } });

await client.policy.create({ name: "Hold refunds", scope: "workspace", tool_pattern: "refund*", outcome: "require_approval" });
await client.policy.dryRun({ against_no_rules: true, limit: 50 });

await client.incidents.create("Bad refunds", "high");
await client.incidents.setControls({ agents_paused: true, agents_paused_reason: "review" });
await client.operations.toolSwitches.turnOff({ toolPattern: "slack_*", reason: "outage" });
await client.operations.stopJobs();
await client.agents.bulk("pause", { teamId }); // or { agentIds: [...] }
```

## Send traces: `@hiro-ai/sdk/observe`

Send an agent you already run, wherever it runs, to Xiakra as traces. It mirrors the Python SDK's `hiro_ai.observe`: the same attribute names, the same capture and anonymizer rules, the same flush report.

```sh
npm i @hiro-ai/sdk @opentelemetry/api @opentelemetry/core @opentelemetry/context-async-hooks \
  @opentelemetry/resources @opentelemetry/sdk-trace-base @opentelemetry/exporter-trace-otlp-http
```

The OpenTelemetry packages are optional peers of the SDK, so the rest of `@hiro-ai/sdk` never needs them.

```ts
import { init, observe, step, updateCurrentRun, flush } from "@hiro-ai/sdk/observe";

await init({ captureContent: true }); // key from HIRO_OBSERVE_KEY, host from HIRO_API_BASE

const answer = observe(async (question: string) => {
  updateCurrentRun({ tags: ["checkout"], metadata: { plan: "pro" }, sessionId: "c_42" });
  return step("lookup", { kind: "tool", costUsd: 0.0279 }, () => search(question));
}, { name: "answer" });

await answer("Where is my order?");
const report = await flush(); // { exported, dropped, timedOut, rejection?, ok }
```

- **`init(options)`** resolves `true` when tracing is on. It never throws: with no key, a missing peer package or a bad base it warns once and resolves `false`, and every other call becomes a plain call. The key comes from `apiKey`, then `HIRO_OBSERVE_KEY`, then a `.env` file in the working directory, and travels only in the `Authorization` header. There is no default host.
- **`observe(fn, options)`** wraps a sync or async function, or a generator, as a step. The outermost call is the run; nested calls nest. Arguments (one argument as itself, several as a list) and the return value are recorded unless `captureInput` or `captureOutput` is `false`.
- **`step(name, options?, fn)`** runs `fn` as a step of the run. `kind` is `model`, `tool`, `subagent`, `workflow`, `retrieval`, `embedding`, `reranker` or `guardrail`. The callback receives a handle with `update()` and `attach()`.
- **`trace(name, { sessionId, userId }, fn)`** marks one conversation turn.
- **`updateCurrentStep(fields)`** and **`updateCurrentRun(fields)`** add input, output, metadata, tags and `costUsd`. Tags and metadata accumulate. A step's tags also show on the run.
- **`setEnvironment(name)`** stamps `hiro.environment` on every span that ends afterwards. **`logFlow(graph)`** records the run's agent graph. **`costUsd`** is your own cost in USD and wins over an estimate.
- **`attach(data, { name, mime, agentId })`** uploads text, bytes or `{ path }` against the current step, in the background, up to 5 MB. Nothing is sent with `captureContent: false`.
- **`inject(headers)`**, **`extract(headers)`** and **`continueTrace(headers, fn)`** carry a W3C `traceparent` between services, so two agents share one trace.
- **`new Client().run(name, options)`** starts a run by hand and returns a `Step` with `step()`, `update()`, `attach()` and `end()`, for code where a callback does not fit.
- **`flush(timeoutMs)`** sends everything buffered and returns what happened since the last flush. `report.ok` is true when nothing was dropped and the flush finished in time. Call it before a short-lived process exits; a normal exit flushes once on its own.
- **`disable()`**, **`enable()`** and `HIRO_OBSERVE_DISABLED=1` switch it all off for the process.

`captureContent: false` keeps prompts, messages, replies, tool payloads, exception messages and attachments inside the process. `anonymizeFields: ["email"]` replaces the named attributes before export, also inside JSON payloads, and `anonymize(key, value)` then sees every attribute and returns the value to send, or `undefined` to drop it.

Only GenAI spans and the spans observe opens are exported, so an app's HTTP and database spans stay out. When the app already registered an OpenTelemetry provider that accepts a span processor, observe joins it; otherwise it exports from its own.

### Frameworks

Model-call libraries are traced through opt-in helpers, because an ES module cannot be patched from outside:

```ts
import * as OpenAI from "openai";
import * as Anthropic from "@anthropic-ai/sdk";
import { instrumentOpenAI, instrumentAnthropic, vercelAiTelemetry } from "@hiro-ai/sdk/observe";
import { OpenTelemetry } from "@ai-sdk/otel";

await instrumentOpenAI(OpenAI);       // needs @arizeai/openinference-instrumentation-openai
await instrumentAnthropic(Anthropic); // needs @arizeai/openinference-instrumentation-anthropic

// Vercel AI SDK 7
await generateText({ model, prompt, telemetry: vercelAiTelemetry({ openTelemetry: OpenTelemetry }) });
// Vercel AI SDK 4 to 6
await generateText({ model, prompt, experimental_telemetry: vercelAiTelemetry() });
```

Each helper follows `captureContent`.

## Connected agents: `connect()`

Keep your agent code and edit its instructions in Xiakra Studio. Publish there and every
running copy picks the change up within about 30 seconds, with no redeploy. It mirrors the
Python SDK's `hiro_ai.connect()`.

```ts
import { connect } from "@hiro-ai/sdk/connect";

const agent = await connect({ fallbackInstructions: "You are a helpful support agent." });

const system = agent.instructions; // the version published for this environment
agent.version;                     // 3, or null while running on the fallback
agent.source;                      // "live", "cache" or "fallback"
```

- It reads `HIRO_OBSERVE_KEY`, `HIRO_AGENT_ID` and `HIRO_API_BASE` (or `apiKey`, `agentId`,
  `baseUrl`); the key and host may also come from a `.env` file in the working directory. The
  key needs the `connected:config` scope, plus `connected:tools` and `connected:gates` for the
  tool and gate calls below. Keys created on the connect page have all three; older keys only
  send traces. A missing key or agent id throws; a network error never does.
- Each environment (development, production) is served the version pinned to it. Publishing
  updates development; production changes only when you promote a version in Studio.
- If Xiakra is unreachable, the agent keeps the version it has, then the last copy saved in
  `.xiakra/cache/` (`cacheDir`), then `fallbackInstructions`. Polling runs on an unref'd timer,
  backs off on failure and never throws; check `agent.source`. `agent.refresh()` pulls now
  and `agent.close()` stops polling.
- When observe's `init()` is running, new spans carry `xiakra.config_version`, so traces show
  which instructions produced them.

Tools and gates:

```ts
import { jsonSchema } from "ai";

await agent.registerTools({ lookupOrder, issueRefund });       // show your code's tools in Studio
const tools = agent.gate({ lookupOrder, issueRefund });         // hold calls a rule says need approval
const verdict = await agent.checkInput(userMessage);            // guardrails, when Studio turns them on
const reply = await agent.tool("slack_get_message").call({ channel: "C1", timestamp: "1.2" });
const managed = { slack_get_message: agent.tool("slack_get_message").asVercelTool(jsonSchema) };
```

- **`registerTools(tools, { framework })`** reports names, descriptions and input schemas,
  never arguments or results. It reads Vercel AI SDK tools in a record keyed by name, OpenAI
  function tools, Anthropic tools, LangChain.js tools and plain named functions (with an empty
  schema). zod schemas are converted with their own `toJSONSchema()`. It resolves how many it
  reported, or 0 when Xiakra could not be reached; it never rejects.
- **`checkInput(text)`**, **`checkOutput(text)`** and **`checkToolResult(text)`** resolve a
  verdict: `decision` (`allow`, `flag`, `block` or `redact`), `reasons`, `allowed` and
  `text(original)`, which returns the redacted text when there is one. With no guardrails
  configured they allow without a network call.
- **`guardToolCall(name, args, { timeoutSeconds })`** resolves whether one call may run. A call
  no approval rule names is allowed without a network call. A held call waits while a person
  decides, up to Studio's approval timeout, and is refused when the approval is rejected,
  expires or times out.
- **`gate(tool, { onRefuse, name })`** puts that check in front of every call of a function, a
  Vercel AI SDK tool (or record of them) or a LangChain.js tool. A refused call returns
  `Tool call refused: <reason>` for the model to read, or throws `ToolCallRefusedError` with
  `onRefuse: "throw"`. A Vercel tool alone has no name, so pass `{ name }` or gate the record.
- **`agent.tools`** and **`agent.tool(key)`** are the Xiakra-managed tools this environment is
  served. `call(args)` runs one in Xiakra with the workspace's credential, after the approval
  check, and resolves its output or a readable `Tool call failed: <message>`.
  `openaiSchema()`, `anthropicSchema()` and `asVercelTool(jsonSchema)` hand it to a model SDK.
- When Xiakra cannot answer a check, the environment's fail mode decides: guardrails fail
  open by default and approvals fail closed. A guardrail verdict decided that way has
  `skipped: true`; an approval that fails open has `decision: "skipped"`.
- The SDK tells Xiakra which gates this process applies (`reportInstance()`), so Studio never
  shows a gate as enforced when your code does not call it. Text and arguments are sent with
  `capture_content` from `captureContent`, else observe's setting.

## Coverage

Which API operations this SDK reaches, and which are deliberately raw-only:
[`docs/sdk-preview/COVERAGE.md`](https://github.com/HiroLabz/hiro-ai-api/blob/staging/docs/sdk-preview/COVERAGE.md). It is generated
from a recording transport driven by the real client, so an operation counts as covered
only if code actually reached it.

## Requirements

Node `^20.19.0 || >=22.12.0` — the releases where `require()` of an ES module is
unflagged, so both `import` and `require` resolve this package. The library entry pulls
in no Node builtins, so it also runs unchanged on Deno, Bun, browsers and edge runtimes;
only the `hiro` CLI needs Node.

## License

Apache-2.0 — see the `LICENSE` file in this package.
