/**
 * Manual runs and steps, for code where a callback does not fit.
 *
 * Nothing here touches the active context: a span lives until `end()`, so a run can start in
 * one callback and finish in another. With tracing off every handle is inert.
 */

import { ROOT_CONTEXT, trace, type Span } from "@opentelemetry/api";
import { attachTo } from "./api";
import type { AttachmentData, AttachmentOptions } from "./attachments";
import { DEFAULT_STEP_NAME, DEFAULT_TRACE_NAME, HIRO_TRACE_ATTR } from "./config";
import { extract } from "./propagation";
import { apply, fail, tracer, type SpanFields } from "./spans";

export type ManualStepOptions = Omit<SpanFields, "name" | "sessionId" | "userId">;

export type ManualRunOptions = {
  input?: unknown;
  metadata?: Record<string, unknown>;
  tags?: readonly string[];
  sessionId?: string;
  userId?: string;
  /** Headers carrying a caller's `traceparent`; the run then continues that trace. */
  headers?: Record<string, string>;
};

/** One span the caller opens and closes itself. */
export class Step {
  constructor(private readonly span?: Span) {}

  get traceId(): string | undefined {
    return this.span?.spanContext().traceId;
  }

  get spanId(): string | undefined {
    return this.span?.spanContext().spanId;
  }

  /** Open a child of this step. */
  step(name: string = DEFAULT_STEP_NAME, options: ManualStepOptions = {}): Step {
    const source = tracer();
    if (source === undefined || this.span === undefined) return new Step();
    const child = source.startSpan(name, {}, trace.setSpan(ROOT_CONTEXT, this.span));
    apply(child, { ...options, kind: options.kind ?? "workflow" });
    return new Step(child);
  }

  /** Set any of input, output, metadata, tags, costUsd or name. */
  update(fields: SpanFields): void {
    apply(this.span, fields);
  }

  attach(data: AttachmentData, options: AttachmentOptions = {}): boolean {
    return attachTo(this.span, data, options);
  }

  /** Close the span. Calling it twice is harmless. */
  end(result: { output?: unknown; error?: unknown } = {}): void {
    if (this.span === undefined || !this.span.isRecording()) return;
    apply(this.span, { output: result.output });
    if (result.error !== undefined) fail(this.span, result.error);
    this.span.end();
  }
}

/** Starts runs by hand; `run.step(...)` then builds the tree under them. */
export class Client {
  /** A new run, or the continuation of the caller's trace when `headers` carry one. */
  run(name: string = DEFAULT_TRACE_NAME, options: ManualRunOptions = {}): Step {
    const source = tracer();
    if (source === undefined) return new Step();
    const parent = (options.headers && extract(options.headers)) || ROOT_CONTEXT;
    const span = source.startSpan(name, { attributes: { [HIRO_TRACE_ATTR]: true } }, parent);
    apply(span, {
      input: options.input,
      metadata: options.metadata,
      tags: options.tags,
      sessionId: options.sessionId,
      userId: options.userId,
    });
    return new Step(span);
  }

  /** Open a child of `parent`. */
  step(parent: Step, name: string = DEFAULT_STEP_NAME, options: ManualStepOptions = {}): Step {
    return parent.step(name, options);
  }
}
