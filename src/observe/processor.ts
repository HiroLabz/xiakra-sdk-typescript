/**
 * Export only the spans Hiro reads: GenAI calls and observe's own spans (spec D12).
 *
 * With content capture off, the processor also strips every attribute that can carry
 * prompt, message, reply, tool argument or tool result text before a span reaches the
 * exporter. The instrumentors are told to hide the same content; this is the second line
 * of defence for spans from an instrumentor Hiro did not configure. It marks each such
 * span's resource with `hiro.capture_content` = false, a fact rather than content, so the
 * server can tell a deliberate choice from content that never arrived. Mirrors
 * `hiro_ai.observe._processor`.
 */

import type { Context, HrTime } from "@opentelemetry/api";
import { SpanStatusCode } from "@opentelemetry/api";
import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import { resourceFromAttributes } from "@opentelemetry/resources";
import type {
  ReadableSpan,
  Span,
  SpanExporter,
  SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import {
  ATTR_CONFIG_VERSION,
  ATTR_ENVIRONMENT,
  CAPTURE_CONTENT_ATTR,
  hasRules,
  HIRO_TRACE_ATTR,
  SCOPE_NAME,
  type AnonymizerRules,
} from "./config";
import { anonymizedAttributes } from "./anonymize";
import { runtime, type ExportCounts } from "./state";
import { isEnabled } from "./state";

export const REDACTED = "[redacted]";
const GENAI_PREFIXES = ["gen_ai.", "llm.", "openinference.", "ai."];
const SCOPE_PREFIXES = ["openinference.", "@arizeai/openinference", "ai", SCOPE_NAME];
const CONTENT_ATTRIBUTES = [
  "input.value",
  "output.value",
  "input.images",
  "output.images",
  "llm.input_messages",
  "llm.output_messages",
  "llm.prompts",
  "llm.choices",
  "llm.function_call",
  "llm.prompt_template.template",
  "llm.prompt_template.variables",
  "embedding.embeddings",
  "retrieval.documents",
  "gen_ai.prompt",
  "gen_ai.completion",
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "ai.prompt",
  "ai.response.text",
  "ai.response.object",
  "ai.response.toolCalls",
  "ai.toolCall.args",
  "ai.toolCall.result",
  "exception.message",
  "exception.stacktrace",
];

type Attributes = ReadableSpan["attributes"];

function inScope(name: string): boolean {
  return SCOPE_PREFIXES.some((prefix) => (prefix === "ai" ? name === "ai" : name.startsWith(prefix)));
}

export function isHiroSpan(span: ReadableSpan): boolean {
  if (inScope(span.instrumentationScope.name)) return true;
  const attributes = span.attributes;
  return (
    attributes[HIRO_TRACE_ATTR] === true ||
    Object.keys(attributes).some((key) => GENAI_PREFIXES.some((prefix) => key.startsWith(prefix)))
  );
}

export function isContentAttribute(key: string): boolean {
  return CONTENT_ATTRIBUTES.some((name) => key === name || key.startsWith(`${name}.`));
}

function withoutContent(attributes: Attributes): Attributes {
  return Object.fromEntries(Object.entries(attributes).filter(([key]) => !isContentAttribute(key)));
}

function copy(span: ReadableSpan, changes: Partial<ReadableSpan>): ReadableSpan {
  const fields: ReadableSpan = {
    name: span.name,
    kind: span.kind,
    spanContext: () => span.spanContext(),
    parentSpanContext: span.parentSpanContext,
    startTime: span.startTime,
    endTime: span.endTime,
    status: span.status,
    attributes: span.attributes,
    links: span.links,
    events: span.events,
    duration: span.duration,
    ended: span.ended,
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
  return { ...fields, ...changes };
}

/** A copy of `span` with no content attributes, marked as captured without content. A failed span's status text is dropped too, because it repeats the exception message. */
export function redactContent(span: ReadableSpan): ReadableSpan {
  return copy(span, {
    resource: span.resource.merge(resourceFromAttributes({ [CAPTURE_CONTENT_ATTR]: false })),
    attributes: withoutContent(span.attributes),
    events: span.events.map((event) => ({
      ...event,
      attributes: withoutContent(event.attributes ?? {}),
    })),
    status: { code: span.status.code },
  });
}

/** A copy of `span` the anonymizer rules have been applied to. */
export function anonymizeSpan(span: ReadableSpan, rules: AnonymizerRules): ReadableSpan {
  let status = span.status;
  if (rules.hook !== undefined && status.message) {
    const described = anonymizedAttributes({ "status.description": status.message }, rules);
    const message = described["status.description"];
    status = { code: status.code, ...(typeof message === "string" ? { message } : {}) };
  }
  return copy(span, {
    attributes: anonymizedAttributes(span.attributes, rules) as Attributes,
    events: span.events.map((event) => ({
      ...event,
      attributes: anonymizedAttributes(event.attributes ?? {}, rules) as Attributes,
    })),
    status,
  });
}

/** Tally what the wrapped exporter delivered and lost, for `flush()` to report. */
export class CountingExporter implements SpanExporter {
  constructor(
    private readonly inner: SpanExporter,
    private readonly counts: ExportCounts
  ) {}

  export(spans: ReadableSpan[], done: (result: ExportResult) => void): void {
    try {
      this.inner.export(spans, (result) => {
        this.counts.settled(spans.length, result.code === ExportResultCode.SUCCESS);
        done(result);
      });
    } catch (error) {
      this.counts.settled(spans.length, false);
      done({ code: ExportResultCode.FAILED, error: error as Error });
    }
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve();
  }
}

type PartialSuccess = { rejectedSpans?: number | string; errorMessage?: string };
type ResponseHandler = { handleResponse(response: { partialSuccess?: PartialSuccess }): void };

/**
 * Watch `exporter`'s responses for rejected spans; the SDK exporter only logs them.
 *
 * It keeps no public hook for them, so this wraps the private response handler. An exporter
 * version without one still exports and counts failures: the only thing lost is the
 * server's rejection count.
 */
export function reportPartialSuccess(
  exporter: unknown,
  counts: ExportCounts,
  warn: (message: string) => void
): boolean {
  const delegate = (exporter as { _delegate?: { _responseHandler?: ResponseHandler } })._delegate;
  const inner = delegate?._responseHandler;
  if (delegate === undefined || inner === undefined) return false;
  delegate._responseHandler = {
    handleResponse(response) {
      const rejected = Number(response?.partialSuccess?.rejectedSpans ?? 0);
      if (rejected > 0) {
        const message = response.partialSuccess?.errorMessage || undefined;
        counts.rejected(rejected, message);
        warn(`Hiro refused ${rejected} span(s): ${message ?? "no reason given"}`);
      }
      inner.handleResponse(response);
    },
  };
  return true;
}

/** Tag a starting span with the config version `connect()` serves, when there is one. */
export function stampConfigVersion(span: Span): void {
  try {
    const version = runtime.configVersion?.();
    if (version !== null && version !== undefined) span.setAttribute(ATTR_CONFIG_VERSION, version);
  } catch {
    // A version that cannot be read is never worth a span.
  }
}

export type ProcessorOptions = {
  captureContent: boolean;
  rules?: AnonymizerRules;
  counts?: ExportCounts;
  warn?: (message: string) => void;
};

/** Wrap an exporting processor so an app's HTTP and database spans stay out of Hiro. */
export class HiroSpanProcessor implements SpanProcessor {
  private stopped = false;
  private readonly counts: ExportCounts;
  private readonly warn: (message: string) => void;

  constructor(
    private readonly inner: SpanProcessor,
    private readonly options: ProcessorOptions
  ) {
    this.counts = options.counts ?? runtime.counts;
    this.warn = options.warn ?? (() => undefined);
  }

  onStart(span: Span, parentContext: Context): void {
    if (this.stopped) return;
    stampConfigVersion(span);
    this.inner.onStart(span, parentContext);
  }

  private prepared(span: ReadableSpan): ReadableSpan {
    let prepared = this.options.captureContent ? span : redactContent(span);
    if (hasRules(this.options.rules)) prepared = anonymizeSpan(prepared, this.options.rules);
    const environment = runtime.environment;
    if (environment && !(ATTR_ENVIRONMENT in prepared.attributes)) {
      prepared = copy(prepared, {
        attributes: { ...prepared.attributes, [ATTR_ENVIRONMENT]: environment },
      });
    }
    return prepared;
  }

  onEnd(span: ReadableSpan): void {
    if (this.stopped || !isEnabled() || !isHiroSpan(span)) return;
    this.counts.handedOff();
    let prepared: ReadableSpan;
    try {
      prepared = this.prepared(span);
    } catch (error) {
      this.warn(`@hiro-ai/sdk/observe dropped a span it could not prepare (${errorName(error)}).`);
      this.counts.settled(1, false);
      return;
    }
    this.inner.onEnd(prepared);
  }

  async shutdown(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    await this.inner.shutdown();
  }

  async forceFlush(): Promise<void> {
    if (!this.stopped) await this.inner.forceFlush();
  }
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

export type { HrTime };
export { SpanStatusCode };
