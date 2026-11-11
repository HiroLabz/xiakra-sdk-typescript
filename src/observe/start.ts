/**
 * Start, flush and stop the export pipeline.
 *
 * `init()` never throws and never blocks the app: with no key, a missing peer package or any
 * other failure it warns once, resolves `false`, and every other call becomes a no-op. The key
 * travels only in the exporter's `Authorization` header. It joins an OpenTelemetry provider
 * the app already has when that provider accepts a span processor, and exports only GenAI
 * spans plus the spans observe itself opens.
 */

import { context, trace } from "@opentelemetry/api";
import { drain, resetAttachments } from "./attachments";
import {
  ENV_FILE_NAME,
  MISSING_KEY_WARNING,
  resolveSettings,
  UnsupportedBaseUrlError,
  UNSUPPORTED_BASE_WARNING,
  type AnonymizerHook,
  type AnonymizerRules,
  type ObserveSettings,
} from "./config";
import { info, resetWarnings, warn } from "./log";
import { ExportCounts, isEnabled, makeReport, runtime, type FlushReport } from "./state";
import { MissingBaseUrlError } from "../base-url";

export type InitOptions = {
  /** Defaults to `HIRO_OBSERVE_KEY`, then a `.env` file in the working directory. */
  apiKey?: string;
  /** Defaults to `HIRO_API_BASE`. There is no built-in host. */
  baseUrl?: string;
  serviceName?: string;
  /** `false` keeps prompts, messages, replies, tool payloads and attachments inside the process. */
  captureContent?: boolean;
  /** Attribute names to replace before export, also inside JSON payloads. */
  anonymizeFields?: readonly string[];
  /** Sees every attribute; returns the value to send, or `undefined` to drop it. */
  anonymize?: AnonymizerHook;
};

type ProviderLike = { getTracer(name: string): unknown; shutdown(): Promise<void> };
type Joinable = { addSpanProcessor?: (processor: unknown) => void; _activeSpanProcessor?: { _spanProcessors?: unknown[] } };

const MISSING_PEER_WARNING =
  "@hiro-ai/sdk/observe is off: install the OpenTelemetry packages it needs: " +
  "npm i @opentelemetry/api @opentelemetry/core @opentelemetry/context-async-hooks " +
  "@opentelemetry/resources @opentelemetry/sdk-trace-base @opentelemetry/exporter-trace-otlp-http";
const NOT_JOINED_WARNING =
  "@hiro-ai/sdk/observe could not add a span processor to the OpenTelemetry provider this app " +
  "already registered, so it exports from its own. Spans that provider creates reach Hiro only " +
  "through the tracer observe hands out.";

let exitFlushRegistered = false;

function joined(processor: unknown): ProviderLike | undefined {
  const proxy = trace.getTracerProvider() as { getDelegate?: () => unknown };
  const delegate = (proxy.getDelegate?.() ?? proxy) as Joinable & ProviderLike;
  if (typeof delegate.getTracer !== "function" || delegate.constructor.name.startsWith("Noop")) return undefined;
  if (typeof delegate.addSpanProcessor === "function") {
    delegate.addSpanProcessor(processor);
    return delegate;
  }
  const processors = delegate._activeSpanProcessor?._spanProcessors;
  if (Array.isArray(processors)) {
    processors.push(processor);
    return delegate;
  }
  warn(NOT_JOINED_WARNING);
  return undefined;
}

async function pipeline(settings: ObserveSettings, rules: AnonymizerRules): Promise<void> {
  const [base, exporters, resources, hooks, hiro] = await Promise.all([
    import("@opentelemetry/sdk-trace-base"),
    import("@opentelemetry/exporter-trace-otlp-http"),
    import("@opentelemetry/resources"),
    import("@opentelemetry/context-async-hooks"),
    import("./processor"),
  ]);
  const counts = new ExportCounts();
  runtime.counts = counts;
  const exporter = new exporters.OTLPTraceExporter({
    url: settings.endpoint,
    headers: settings.headers,
    compression: "gzip",
  } as ConstructorParameters<typeof exporters.OTLPTraceExporter>[0]);
  hiro.reportPartialSuccess(exporter, counts, warn);
  const processor = new hiro.HiroSpanProcessor(
    new base.BatchSpanProcessor(new hiro.CountingExporter(exporter, counts)),
    { captureContent: settings.captureContent, rules, counts, warn }
  );
  const manager = new hooks.AsyncLocalStorageContextManager().enable();
  const registered = context.setGlobalContextManager(manager);
  let provider = joined(processor);
  if (provider === undefined) {
    const fresh = new base.BasicTracerProvider({
      resource: resources.resourceFromAttributes(
        settings.serviceName ? { "service.name": settings.serviceName } : {}
      ),
      spanProcessors: [processor],
    });
    trace.setGlobalTracerProvider(fresh);
    provider = fresh;
  }
  runtime.processor = processor;
  runtime.provider = provider;
  runtime.settings = settings;
  runtime.teardown.push(() => {
    if (registered) context.disable();
    trace.disable();
  });
}

function registerExitFlush(): void {
  if (exitFlushRegistered) return;
  exitFlushRegistered = true;
  process.once("beforeExit", () => {
    void flush().catch(() => undefined);
  });
}

/** Start sending traces to Hiro. Resolves whether tracing is active. */
export async function init(options: InitOptions = {}): Promise<boolean> {
  if (runtime.processor !== undefined) return true;
  if (!isEnabled()) {
    info("@hiro-ai/sdk/observe is off: it is disabled for this process.");
    return false;
  }
  try {
    const folder = process.cwd();
    const resolved = resolveSettings({
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      serviceName: options.serviceName,
      captureContent: options.captureContent ?? true,
      env: process.env,
      folder,
    });
    if (resolved === undefined) {
      warn(MISSING_KEY_WARNING(folder));
      return false;
    }
    if (resolved.warning) warn(resolved.warning);
    const fields = new Set((options.anonymizeFields ?? []).map((field) => field.toLowerCase()));
    await pipeline(resolved.settings, { fields, hook: options.anonymize });
  } catch (error) {
    if (error instanceof UnsupportedBaseUrlError) warn(UNSUPPORTED_BASE_WARNING);
    else if (error instanceof MissingBaseUrlError) warn(`@hiro-ai/sdk/observe is off: ${error.message}`);
    else if (isMissingModule(error)) warn(MISSING_PEER_WARNING);
    else warn(`@hiro-ai/sdk/observe is off: tracing could not start (${(error as Error)?.name ?? "error"}).`);
    return false;
  }
  registerExitFlush();
  return true;
}

function isMissingModule(error: unknown): boolean {
  return (error as { code?: string })?.code === "ERR_MODULE_NOT_FOUND" || /Cannot find (module|package)/.test(String((error as Error)?.message));
}

/** Stop exporting from now on; every observe call in this process becomes a no-op. */
export function disable(): void {
  runtime.forcedEnabled = false;
}

/** Undo `disable()` or `HIRO_OBSERVE_DISABLED` for this process. */
export function enable(): void {
  runtime.forcedEnabled = true;
}

/**
 * Send buffered spans and attachments now and report what happened since the last flush.
 *
 * Call it before a short-lived process exits. `report.ok` is true when nothing was dropped
 * and the flush finished in time.
 */
export async function flush(timeoutMs = 5000): Promise<FlushReport> {
  const processor = runtime.processor;
  if (processor === undefined) return makeReport();
  const handed = runtime.counts.pending();
  const uploaded = await drain(timeoutMs);
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const completed = await Promise.race([
    processor.forceFlush().then(
      () => true,
      () => true
    ),
    expired,
  ]);
  clearTimeout(timer);
  return runtime.counts.report(handed, !(completed && uploaded));
}

/** Stop the pipeline and forget its state. Meant for tests. */
export async function resetForTests(): Promise<void> {
  resetAttachments();
  resetWarnings();
  const processor = runtime.processor;
  const teardown = runtime.teardown;
  runtime.reset();
  await processor?.shutdown().catch(() => undefined);
  for (const undo of teardown) undo();
}

export { ENV_FILE_NAME };
