/**
 * The Vercel AI SDK emits OpenTelemetry spans when its telemetry setting is on. Pass this as
 * that setting and its spans reach Hiro.
 *
 * AI SDK 4 to 6: `generateText({ model, prompt, experimental_telemetry: vercelAiTelemetry() })`.
 * AI SDK 7 moved OpenTelemetry into `@ai-sdk/otel`; hand its class over:
 * `generateText({ model, prompt, telemetry: vercelAiTelemetry({ openTelemetry: OpenTelemetry }) })`.
 *
 * It hands the SDK observe's own tracer, so the spans arrive even when the app registered a
 * provider observe could not join, and it follows `captureContent` for prompts and replies.
 */

import type { Tracer } from "@opentelemetry/api";
import { runtime } from "../state";
import { tracer } from "../spans";

export type VercelAiTelemetryOptions<Integration = unknown> = {
  functionId?: string;
  metadata?: Record<string, string | number | boolean>;
  /** The `OpenTelemetry` class of `@ai-sdk/otel`, for AI SDK 7. */
  openTelemetry?: new (options: { tracer: Tracer }) => Integration;
};

export type VercelAiTelemetry<Integration = never> = {
  isEnabled: boolean;
  functionId?: string;
  metadata?: Record<string, string | number | boolean>;
  recordInputs?: boolean;
  recordOutputs?: boolean;
  tracer?: Tracer;
  integrations?: Integration;
};

export function vercelAiTelemetry<Integration = never>(
  options: VercelAiTelemetryOptions<Integration> = {}
): VercelAiTelemetry<Integration> {
  const source = tracer();
  if (source === undefined) return { isEnabled: false };
  const capture = runtime.settings?.captureContent !== false;
  const { openTelemetry, ...settings } = options;
  return {
    isEnabled: true,
    ...settings,
    recordInputs: capture,
    recordOutputs: capture,
    tracer: source,
    ...(openTelemetry === undefined ? {} : { integrations: new openTelemetry({ tracer: source }) }),
  };
}
