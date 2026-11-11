/**
 * Upload a file against one step: `POST /v1/otlp/v1/attachments` (P04, decision 10).
 *
 * Uploads run in the background so `attach()` never blocks the app on the network, and
 * `flush()` waits for them. A failed upload warns once and is never thrown. The body is
 * multipart, keyed by the step's OTLP trace and span ids, so it does not matter whether the
 * upload or the span reaches the server first.
 */

import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { MAX_ATTACHMENT_BYTES, type ObserveSettings } from "./config";
import { warn } from "./log";

const UPLOAD_TIMEOUT_MS = 30_000;
const DEFAULT_NAME = "attachment";
const DEFAULT_MIME = "application/octet-stream";
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".html": "text/html",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

/** Text, bytes, or a file on disk named by `{ path }`. */
export type AttachmentData = string | Uint8Array | ArrayBuffer | { path: string };

export type AttachmentOptions = { name?: string; mime?: string; agentId?: string };

export type AttachmentTarget = { traceId: string; spanId: string };

const pending = new Set<Promise<void>>();

type Read = { body: Uint8Array; fileName?: string } | undefined;

async function read(data: AttachmentData): Promise<Read> {
  if (typeof data === "string") return { body: new TextEncoder().encode(data) };
  if (data instanceof ArrayBuffer) return { body: new Uint8Array(data) };
  if (data instanceof Uint8Array) return { body: data };
  try {
    const size = (await stat(data.path)).size;
    if (size > MAX_ATTACHMENT_BYTES) return { body: new Uint8Array(MAX_ATTACHMENT_BYTES + 1) };
    return { body: await readFile(data.path), fileName: basename(data.path) };
  } catch (error) {
    warn(`@hiro-ai/sdk/observe could not read the attachment (${(error as Error).name}).`);
    return undefined;
  }
}

function mediaType(data: AttachmentData, name: string, mime?: string): string {
  if (mime) return mime;
  const guessed = MIME_BY_EXTENSION[extname(name).toLowerCase()];
  if (guessed) return guessed;
  return typeof data === "string" ? "text/plain" : DEFAULT_MIME;
}

async function upload(settings: ObserveSettings, form: FormData): Promise<void> {
  try {
    const response = await fetch(settings.attachmentsEndpoint, {
      method: "POST",
      headers: settings.headers,
      body: form,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!response.ok) {
      warn(`@hiro-ai/sdk/observe could not upload an attachment (${response.status}).`);
    }
  } catch (error) {
    warn(`@hiro-ai/sdk/observe could not upload an attachment (${(error as Error).name}).`);
  }
}

async function prepare(
  settings: ObserveSettings,
  target: AttachmentTarget,
  data: AttachmentData,
  options: AttachmentOptions
): Promise<void> {
  const loaded = await read(data);
  if (loaded === undefined) return;
  const { body, fileName } = loaded;
  if (body.byteLength === 0) {
    warn("@hiro-ai/sdk/observe skipped an empty attachment.");
    return;
  }
  if (body.byteLength > MAX_ATTACHMENT_BYTES) {
    warn(`@hiro-ai/sdk/observe skipped an attachment over ${MAX_ATTACHMENT_BYTES} bytes.`);
    return;
  }
  const label = options.name ?? fileName ?? DEFAULT_NAME;
  const form = new FormData();
  form.set("trace_id", target.traceId);
  form.set("span_id", target.spanId);
  form.set("name", label);
  if (options.agentId) form.set("agent_id", options.agentId);
  const blob = new Blob([body as BlobPart], { type: mediaType(data, label, options.mime) });
  form.set("file", blob, label);
  await upload(settings, form);
}

/** Queue one upload in the background. Always `true`: a bad file warns when it is read. */
export function enqueue(
  settings: ObserveSettings,
  target: AttachmentTarget,
  data: AttachmentData,
  options: AttachmentOptions = {}
): boolean {
  const task = prepare(settings, target, data, options).finally(() => pending.delete(task));
  pending.add(task);
  return true;
}

/** Wait for queued uploads. `false` when some were still running at the timeout. */
export async function drain(timeoutMs: number): Promise<boolean> {
  const waiting = [...pending];
  if (waiting.length === 0) return true;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([Promise.all(waiting).then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function resetAttachments(): void {
  pending.clear();
}
