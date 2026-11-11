/**
 * Send an existing agent's traces to Hiro (ADR-0023). `import { init, observe } from "@hiro-ai/sdk/observe"`.
 *
 * Needs the optional OpenTelemetry packages: `@opentelemetry/api`, `core`, `context-async-hooks`,
 * `resources`, `sdk-trace-base` and `exporter-trace-otlp-http`. Mirrors `hiro_ai.observe` in the Python SDK.
 */

export {
  attach,
  logFlow,
  observe,
  setEnvironment,
  step,
  StepHandle,
  trace,
  updateCurrentRun,
  updateCurrentStep,
  type ObserveOptions,
  type StepOptions,
  type TraceOptions,
} from "./api";
export type { AttachmentData, AttachmentOptions } from "./attachments";
export { Client, Step, type ManualRunOptions, type ManualStepOptions } from "./client";
export type { AnonymizerHook } from "./config";
export { OBSERVE_DISABLED_ENV, OBSERVE_KEY_ENV, OTLP_TRACES_PATH } from "./config";
export { continueTrace, extract, inject } from "./propagation";
export { disable, enable, flush, init, resetForTests, type InitOptions } from "./start";
export type { SpanFields, StepKind } from "./spans";
export type { FlushReport } from "./state";
export { vercelAiTelemetry, type VercelAiTelemetryOptions } from "./integrations/vercel-ai";
export { instrumentOpenAI } from "./integrations/openai";
export { instrumentAnthropic } from "./integrations/anthropic";
