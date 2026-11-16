/**
 * What one process knows about observe: the running pipeline, the toggle, the flush counts.
 *
 * Imports no OpenTelemetry package, so `flush()`, `disable()` and the rest stay harmless
 * no-ops in an app that never installed the optional peers.
 */

import { disabledByEnvironment, type ObserveSettings } from "./config";

/**
 * What happened to the spans since the previous flush.
 *
 * `dropped` counts spans a failed export lost, spans the server refused through OTLP's
 * `partialSuccess` and spans that never reached the exporter. `ok` is true when nothing
 * was dropped and the flush finished inside its timeout.
 */
export type FlushReport = {
  exported: number;
  dropped: number;
  timedOut: boolean;
  rejection?: string;
  ok: boolean;
};

export function makeReport(
  fields: Partial<Omit<FlushReport, "ok">> = {}
): FlushReport {
  const report = { exported: 0, dropped: 0, timedOut: false, ...fields };
  return { ...report, ok: !report.timedOut && report.dropped === 0 };
}

/** Tally between flushes; the exporter's callbacks write to it. */
export class ExportCounts {
  private handed = 0;
  private sent = 0;
  private failed = 0;
  private rejectedCount = 0;
  private rejection: string | undefined;

  handedOff(): void {
    this.handed += 1;
  }

  settled(count: number, ok: boolean): void {
    if (ok) this.sent += count;
    else this.failed += count;
  }

  rejected(count: number, message?: string): void {
    this.rejectedCount += count;
    this.rejection = message || this.rejection;
  }

  /** Spans handed off so far; read before a flush so later spans do not count as lost. */
  pending(): number {
    return this.handed;
  }

  report(handedBeforeFlush: number, timedOut: boolean): FlushReport {
    const settled = this.sent + this.failed;
    const lost = timedOut ? 0 : Math.max(handedBeforeFlush - settled, 0);
    const report = makeReport({
      exported: Math.max(this.sent - this.rejectedCount, 0),
      dropped: this.failed + this.rejectedCount + lost,
      timedOut,
      ...(this.rejection === undefined ? {} : { rejection: this.rejection }),
    });
    this.handed = Math.max(this.handed - settled - lost, 0);
    this.sent = this.failed = this.rejectedCount = 0;
    this.rejection = undefined;
    return report;
  }
}

/** The pipeline `init()` started, shared by every module of the package. */
export class Runtime {
  processor: { forceFlush(): Promise<void>; shutdown(): Promise<void> } | undefined;
  provider: { getTracer(name: string): unknown; shutdown(): Promise<void> } | undefined;
  settings: ObserveSettings | undefined;
  environment: string | undefined;
  forcedEnabled: boolean | undefined;
  counts = new ExportCounts();
  teardown: Array<() => void> = [];
  /**
   * The config version `connect()` is serving, read as each span starts and stamped as
   * `xiakra.config_version`. It belongs to the connected agent, not to the pipeline, so
   * `reset()` leaves it; the agent clears it on `close()`.
   */
  configVersion: (() => number | null) | undefined;

  reset(): void {
    this.processor = undefined;
    this.provider = undefined;
    this.settings = undefined;
    this.environment = undefined;
    this.forcedEnabled = undefined;
    this.counts = new ExportCounts();
    this.teardown = [];
  }
}

export const runtime = new Runtime();

/** A runtime `disable()` or `enable()` first, then `HIRO_OBSERVE_DISABLED`. */
export function isEnabled(): boolean {
  if (runtime.forcedEnabled !== undefined) return runtime.forcedEnabled;
  return !disabledByEnvironment(process.env);
}
