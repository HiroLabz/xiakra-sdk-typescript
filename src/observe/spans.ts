/**
 * The span plumbing the public calls share: which tracer, which run, how fields are set.
 *
 * Attribute names are the ones the API reads (`S/domain/otlp.py`). A step's kind travels as
 * `openinference.span.kind`, because the server maps that family onto its step kinds.
 */

import {
  context,
  createContextKey,
  SpanStatusCode,
  trace,
  type Context,
  type Span,
  type Tracer,
} from "@opentelemetry/api";
import {
  ATTR_COST_USD,
  ATTR_INPUT,
  ATTR_METADATA,
  ATTR_OUTPUT,
  ATTR_SESSION_ID,
  ATTR_SPAN_KIND,
  ATTR_TAGS,
  ATTR_USER_ID,
  HIRO_TRACE_ATTR,
  SCOPE_NAME,
} from "./config";
import { warn } from "./log";
import { isEnabled, runtime } from "./state";

const RUN_KEY = createContextKey("hiro.observe.run");
const WORKFLOW = "CHAIN";
const KINDS: Readonly<Record<string, string>> = {
  model: "LLM",
  llm: "LLM",
  embedding: "EMBEDDING",
  tool: "TOOL",
  subagent: "AGENT",
  agent: "AGENT",
  workflow: WORKFLOW,
  chain: WORKFLOW,
  retrieval: "RETRIEVER",
  retriever: "RETRIEVER",
  reranker: "RERANKER",
  guardrail: "GUARDRAIL",
};

export type StepKind =
  | "model"
  | "llm"
  | "embedding"
  | "tool"
  | "subagent"
  | "agent"
  | "workflow"
  | "chain"
  | "retrieval"
  | "retriever"
  | "reranker"
  | "guardrail";

/** The fields a span can be given, by `step()`, `updateCurrentStep()` and the manual client. */
export type SpanFields = {
  kind?: StepKind;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  tags?: readonly string[];
  /** Your own cost in USD for this step; it wins over a provider-reported or estimated cost. */
  costUsd?: number;
  name?: string;
  sessionId?: string;
  userId?: string;
};

type Accumulated = { tags: string[]; metadata: Record<string, unknown> };
const accumulated = new WeakMap<Span, Accumulated>();

/** The tracer to open spans with, or `undefined` while tracing is off. */
export function tracer(): Tracer | undefined {
  if (runtime.provider === undefined || !isEnabled()) return undefined;
  return runtime.provider.getTracer(SCOPE_NAME) as Tracer;
}

/** The span standing for this run, unless it has already ended. */
export function currentRun(ctx: Context = context.active()): Span | undefined {
  const span = ctx.getValue(RUN_KEY) as Span | undefined;
  return span?.isRecording() ? span : undefined;
}

/** The recording span in the active context, if any. */
export function currentStep(): Span | undefined {
  if (tracer() === undefined) return undefined;
  const span = trace.getActiveSpan();
  return span?.isRecording() ? span : undefined;
}

/** `value` as the text a span attribute can hold. */
export function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, (_key, item: unknown) => (typeof item === "bigint" ? String(item) : item)) ?? String(value);
  } catch {
    return "<unserializable>";
  }
}

/** A cost the application states itself, or `undefined` when it cannot be one. */
export function validCost(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const cost = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (typeof value === "boolean" || !Number.isFinite(cost) || cost < 0) {
    warn("@hiro-ai/sdk/observe ignored a cost that is not a number at or above 0.");
    return undefined;
  }
  return cost;
}

function stateOf(span: Span): Accumulated {
  let state = accumulated.get(span);
  if (state === undefined) {
    state = { tags: [], metadata: {} };
    accumulated.set(span, state);
  }
  return state;
}

/** Set these fields on `span`, keeping tags and metadata it already has. */
export function apply(span: Span | undefined, fields: SpanFields): void {
  if (span === undefined || !span.isRecording()) return;
  if (fields.name) span.updateName(fields.name);
  if (fields.kind !== undefined) {
    const declared = KINDS[String(fields.kind).toLowerCase()];
    if (declared === undefined) warn(`@hiro-ai/sdk/observe ignored the unknown step kind '${String(fields.kind)}'.`);
    else span.setAttribute(ATTR_SPAN_KIND, declared);
  }
  if (fields.input !== undefined) span.setAttribute(ATTR_INPUT, textOf(fields.input));
  if (fields.output !== undefined) span.setAttribute(ATTR_OUTPUT, textOf(fields.output));
  if (fields.metadata !== undefined && Object.keys(fields.metadata).length > 0) {
    const state = stateOf(span);
    state.metadata = { ...state.metadata, ...fields.metadata };
    span.setAttribute(ATTR_METADATA, textOf(state.metadata));
  }
  if (fields.tags !== undefined && fields.tags.length > 0) {
    const state = stateOf(span);
    state.tags = [...new Set([...state.tags, ...fields.tags])];
    span.setAttribute(ATTR_TAGS, state.tags);
  }
  const cost = validCost(fields.costUsd);
  if (cost !== undefined) span.setAttribute(ATTR_COST_USD, cost);
  if (fields.sessionId) span.setAttribute(ATTR_SESSION_ID, fields.sessionId);
  if (fields.userId) span.setAttribute(ATTR_USER_ID, fields.userId);
}

export type Started = { span: Span; isRun: boolean };

/** Open a span under the active context; the outermost one is the run. */
export function begin(name: string, fields: SpanFields = {}): Started | undefined {
  const source = tracer();
  if (source === undefined) return undefined;
  const isRun = currentRun() === undefined;
  const span = source.startSpan(name);
  if (isRun && fields.kind === undefined) span.setAttribute(HIRO_TRACE_ATTR, true);
  apply(span, { ...fields, kind: fields.kind ?? (isRun ? undefined : "workflow") });
  return { span, isRun };
}

/** The context in which `span` is current, and is the run when `isRun`. */
export function contextFor(span: Span, isRun: boolean): Context {
  const base = trace.setSpan(context.active(), span);
  return isRun ? base.setValue(RUN_KEY, span) : base;
}

export function runIn<T>(span: Span, isRun: boolean, fn: () => T): T {
  return context.with(contextFor(span, isRun), fn);
}

/** Mark `span` as failed from `error` and return it. */
export function fail(span: Span, error: unknown): void {
  if (!span.isRecording()) return;
  const failure = error instanceof Error ? error : new Error(String(error));
  span.recordException(failure);
  span.setStatus({ code: SpanStatusCode.ERROR, message: `${failure.name}: ${failure.message}` });
}
