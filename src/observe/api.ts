/**
 * The tracing calls an application makes: the wrapper, steps and the update helpers.
 *
 * Every call here is safe to leave in place: with tracing off (no `init()`, a missing peer
 * dependency, a missing key, `disable()`, or `HIRO_OBSERVE_DISABLED`) each one just runs your
 * function, and an attribute that cannot be serialized is skipped rather than thrown.
 */

import type { Span } from "@opentelemetry/api";
import { enqueue, type AttachmentData, type AttachmentOptions } from "./attachments";
import { ATTR_FLOW, DEFAULT_STEP_NAME, DEFAULT_TRACE_NAME, HIRO_TRACE_ATTR, ATTR_SESSION_ID, ATTR_USER_ID } from "./config";
import { warn } from "./log";
import { runtime } from "./state";
import {
  apply,
  begin,
  currentRun,
  currentStep,
  fail,
  runIn,
  textOf,
  tracer,
  type SpanFields,
  type StepKind,
} from "./spans";

/** A step handed to the callback of `step()`; every method is inert while tracing is off. */
export class StepHandle {
  constructor(private readonly span?: Span) {}

  get traceId(): string | undefined {
    return this.span?.spanContext().traceId;
  }

  get spanId(): string | undefined {
    return this.span?.spanContext().spanId;
  }

  /** Set any of input, output, metadata, tags, costUsd or name; tags and metadata accumulate. */
  update(fields: SpanFields): void {
    apply(this.span, fields);
  }

  attach(data: AttachmentData, options: AttachmentOptions = {}): boolean {
    return attachTo(this.span, data, options);
  }
}

export type StepOptions = Omit<SpanFields, "name" | "sessionId" | "userId">;

export type TraceOptions = { sessionId?: string; userId?: string };

async function settle<T>(span: Span, result: Promise<T>): Promise<T> {
  try {
    return await result;
  } catch (error) {
    fail(span, error);
    throw error;
  }
}

function runSpan<T>(started: { span: Span; isRun: boolean }, fn: () => T, output?: (value: unknown) => void): T {
  const { span, isRun } = started;
  let value: T;
  try {
    value = runIn(span, isRun, fn);
  } catch (error) {
    fail(span, error);
    span.end();
    throw error;
  }
  if (value instanceof Promise) {
    return settle(span, value as Promise<unknown>)
      .then((resolved) => {
        output?.(resolved);
        return resolved;
      })
      .finally(() => span.end()) as T;
  }
  output?.(value);
  span.end();
  return value;
}

/** One conversation turn: groups every model call inside into a session and end user. */
export function trace<T>(
  name: string,
  options: TraceOptions,
  fn: () => T
): T;
export function trace<T>(name: string, fn: () => T): T;
export function trace<T>(name: string, second: TraceOptions | (() => T), third?: () => T): T {
  const [options, fn] = typeof second === "function" ? [{}, second] : [second, third as () => T];
  const source = tracer();
  if (source === undefined) return fn();
  const span = source.startSpan(name || DEFAULT_TRACE_NAME, { attributes: { [HIRO_TRACE_ATTR]: true } });
  if (options.sessionId) span.setAttribute(ATTR_SESSION_ID, options.sessionId);
  if (options.userId) span.setAttribute(ATTR_USER_ID, options.userId);
  return runSpan({ span, isRun: currentRun() === undefined }, fn);
}

/** One step of the run; `kind` is model, tool, subagent, workflow, retrieval or guardrail. */
export function step<T>(name: string, options: StepOptions, fn: (step: StepHandle) => T): T;
export function step<T>(name: string, fn: (step: StepHandle) => T): T;
export function step<T>(
  name: string,
  second: StepOptions | ((step: StepHandle) => T),
  third?: (step: StepHandle) => T
): T {
  const [options, fn] = typeof second === "function" ? [{}, second] : [second, third as (step: StepHandle) => T];
  const started = begin(name || DEFAULT_STEP_NAME, options);
  if (started === undefined) return fn(new StepHandle());
  return runSpan(started, () => fn(new StepHandle(started.span)));
}

export type ObserveOptions = {
  name?: string;
  kind?: StepKind;
  captureInput?: boolean;
  captureOutput?: boolean;
  metadata?: Record<string, unknown>;
  tags?: readonly string[];
};

function argumentsOf(args: unknown[]): unknown {
  return args.length === 1 ? args[0] : args;
}

function isIterable(value: unknown, symbol: symbol): boolean {
  return typeof value === "object" && value !== null && symbol in value;
}

function tracedAsyncIterable<T>(source: AsyncIterable<T>, started: { span: Span; isRun: boolean }): AsyncGenerator<T> {
  const { span, isRun } = started;
  async function* generate(): AsyncGenerator<T> {
    const iterator = source[Symbol.asyncIterator]();
    try {
      for (;;) {
        const next = await runIn(span, isRun, () => iterator.next());
        if (next.done) return;
        yield next.value;
      }
    } catch (error) {
      fail(span, error);
      throw error;
    } finally {
      await iterator.return?.();
      span.end();
    }
  }
  return generate();
}

function isGenerator(value: unknown): value is Generator<unknown> {
  return typeof value === "object" && value !== null && Object.prototype.toString.call(value) === "[object Generator]";
}

function tracedGenerator<T>(source: Generator<T>, started: { span: Span; isRun: boolean }): Generator<T> {
  const { span, isRun } = started;
  function* generate(): Generator<T> {
    try {
      for (;;) {
        const next = runIn(span, isRun, () => source.next());
        if (next.done) return;
        yield next.value;
      }
    } catch (error) {
      fail(span, error);
      throw error;
    } finally {
      source.return(undefined);
      span.end();
    }
  }
  return generate();
}

/**
 * Trace a function as a step; the outermost call is the run. Nested calls nest.
 *
 * Arguments (a single argument as itself, several as a list) and the return value are
 * recorded unless turned off here or by `captureContent: false`. An async generator's items
 * are not buffered into the output. Works for sync and async functions alike.
 */
export function observe<A extends unknown[], R>(
  fn: (...args: A) => R,
  options: ObserveOptions = {}
): (...args: A) => R {
  const label = options.name ?? (fn.name || "anonymous");
  const wrapped = (...args: A): R => {
    if (tracer() === undefined) return fn(...args);
    const started = begin(label, {
      kind: options.kind,
      input: options.captureInput === false ? undefined : argumentsOf(args),
      metadata: options.metadata,
      tags: options.tags,
    });
    if (started === undefined) return fn(...args);
    const record = (value: unknown): void => {
      if (options.captureOutput !== false) apply(started.span, { output: value });
    };
    const value = runIn(started.span, started.isRun, () => {
      try {
        return fn(...args);
      } catch (error) {
        fail(started.span, error);
        started.span.end();
        throw error;
      }
    });
    if (isIterable(value, Symbol.asyncIterator)) {
      return tracedAsyncIterable(value as AsyncIterable<unknown>, started) as R;
    }
    if (isGenerator(value)) return tracedGenerator(value, started) as R;
    if (value instanceof Promise) {
      return settle(started.span, value)
        .then((resolved: unknown) => {
          record(resolved);
          return resolved;
        })
        .finally(() => started.span.end()) as R;
    }
    record(value);
    started.span.end();
    return value;
  };
  Object.defineProperty(wrapped, "name", { value: fn.name });
  return wrapped;
}

/** Add to the step in progress; tags and metadata accumulate. */
export function updateCurrentStep(fields: Omit<SpanFields, "kind" | "sessionId" | "userId">): void {
  apply(currentStep(), fields);
}

function runTarget(): Span | undefined {
  return currentRun() ?? currentStep();
}

/** Add to the run in progress, whichever step is current. */
export function updateCurrentRun(
  fields: Pick<SpanFields, "input" | "output" | "metadata" | "tags" | "sessionId" | "userId">
): void {
  apply(runTarget(), fields);
}

/** Name the environment for every span ending from now on; `undefined` clears it. */
export function setEnvironment(environment?: string | null): void {
  runtime.environment = environment || undefined;
}

/** Record the run's agent graph, drawn as its Flow panel. */
export function logFlow(flow: Record<string, unknown>): void {
  if (typeof flow !== "object" || flow === null || Array.isArray(flow)) {
    warn("@hiro-ai/sdk/observe ignored a flow that is not an object.");
    return;
  }
  runTarget()?.setAttribute(ATTR_FLOW, textOf(flow));
}

/** Upload `data` against `span`. `false` when nothing will be sent. */
export function attachTo(span: Span | undefined, data: AttachmentData, options: AttachmentOptions = {}): boolean {
  const settings = runtime.settings;
  if (span === undefined || settings === undefined || tracer() === undefined || !settings.captureContent) {
    return false;
  }
  const { traceId, spanId } = span.spanContext();
  return enqueue(settings, { traceId, spanId }, data, options);
}

/** Attach bytes, text or a file to the current step; nothing is sent with capture off. */
export function attach(data: AttachmentData, options: AttachmentOptions = {}): boolean {
  const span = currentStep();
  if (span === undefined) {
    if (tracer() !== undefined) warn("@hiro-ai/sdk/observe skipped an attachment made outside any step.");
    return false;
  }
  return attachTo(span, data, options);
}
