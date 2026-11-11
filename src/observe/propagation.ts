/**
 * W3C `traceparent` across process boundaries, so two agents share one trace.
 *
 * `inject` writes the current step's context into outgoing headers; `continueTrace` runs a
 * function as the remote caller's child. On the server, a workspace key then links the runs
 * of one trace across its agents.
 */

import { context, ROOT_CONTEXT, trace, TraceFlags, type Context } from "@opentelemetry/api";

const HEADER = "traceparent";
const PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const EMPTY_TRACE = "0".repeat(32);
const EMPTY_SPAN = "0".repeat(16);

/** `headers` with this step's `traceparent` added; a new object when none is given. */
export function inject(headers: Record<string, string> = {}): Record<string, string> {
  const span = trace.getSpan(context.active());
  if (span === undefined) return headers;
  const { traceId, spanId, traceFlags } = span.spanContext();
  headers[HEADER] = `00-${traceId}-${spanId}-${(traceFlags & TraceFlags.SAMPLED).toString(16).padStart(2, "0")}`;
  return headers;
}

/** The OpenTelemetry context a caller's `traceparent` names, or `undefined` without one. */
export function extract(headers: Record<string, string | string[] | undefined>): Context | undefined {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === HEADER);
  const raw = Array.isArray(entry?.[1]) ? entry[1][0] : entry?.[1];
  const match = PATTERN.exec((raw ?? "").trim().toLowerCase());
  if (match === null) return undefined;
  const [, traceId, spanId, flags] = match;
  if (traceId === undefined || spanId === undefined || traceId === EMPTY_TRACE || spanId === EMPTY_SPAN) {
    return undefined;
  }
  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId,
    spanId,
    traceFlags: Number.parseInt(flags ?? "01", 16) & TraceFlags.SAMPLED,
    isRemote: true,
  });
}

/** Run `fn` as a continuation of the trace named in `headers`. */
export function continueTrace<T>(headers: Record<string, string | string[] | undefined>, fn: () => T): T {
  const extracted = extract(headers);
  return extracted === undefined ? fn() : context.with(extracted, fn);
}
