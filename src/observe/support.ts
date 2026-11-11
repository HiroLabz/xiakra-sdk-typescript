/** A local OTLP/HTTP receiver for the tests: it keeps what the exporter and the uploader send. */

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";

export type SeenSpan = {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  attributes: Record<string, unknown>;
  status?: { code?: number; message?: string };
  events: Array<{ name: string; attributes: Record<string, unknown> }>;
  resource: Record<string, unknown>;
};

export type SeenUpload = {
  fields: Record<string, string>;
  file?: { name: string; type: string; bytes: Uint8Array };
  authorization?: string;
};

export type Receiver = {
  baseUrl: string;
  spans: SeenSpan[];
  uploads: SeenUpload[];
  authorizations: string[];
  respondWith: (reply: { status: number; body?: unknown } | undefined) => void;
  close: () => Promise<void>;
};

type RawValue = {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values?: RawValue[] };
};
type RawAttribute = { key: string; value: RawValue };

function valueOf(raw: RawValue): unknown {
  if (raw.stringValue !== undefined) return raw.stringValue;
  if (raw.intValue !== undefined) return Number(raw.intValue);
  if (raw.doubleValue !== undefined) return raw.doubleValue;
  if (raw.boolValue !== undefined) return raw.boolValue;
  if (raw.arrayValue !== undefined) return (raw.arrayValue.values ?? []).map(valueOf);
  return undefined;
}

function attributesOf(raw: RawAttribute[] | undefined): Record<string, unknown> {
  return Object.fromEntries((raw ?? []).map((item) => [item.key, valueOf(item.value)]));
}

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  return request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body;
}

type RawSpan = {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  attributes?: RawAttribute[];
  status?: SeenSpan["status"];
  events?: Array<{ name: string; attributes?: RawAttribute[] }>;
};
type RawExport = {
  resourceSpans?: Array<{
    resource?: { attributes?: RawAttribute[] };
    scopeSpans?: Array<{ spans?: RawSpan[] }>;
  }>;
};

function collect(payload: RawExport, into: SeenSpan[]): void {
  for (const resourceSpans of payload.resourceSpans ?? []) {
    const resource = attributesOf(resourceSpans.resource?.attributes);
    for (const scope of resourceSpans.scopeSpans ?? []) {
      for (const span of scope.spans ?? []) {
        into.push({
          name: span.name,
          traceId: span.traceId,
          spanId: span.spanId,
          ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
          attributes: attributesOf(span.attributes),
          ...(span.status ? { status: span.status } : {}),
          events: (span.events ?? []).map((event) => ({
            name: event.name,
            attributes: attributesOf(event.attributes),
          })),
          resource,
        });
      }
    }
  }
}

async function readUpload(request: IncomingMessage, body: Buffer): Promise<SeenUpload> {
  const form = await new Response(new Uint8Array(body), {
    headers: { "content-type": request.headers["content-type"] ?? "" },
  }).formData();
  const upload: SeenUpload = { fields: {}, authorization: request.headers.authorization };
  const entries: Array<[string, FormDataEntryValue]> = [];
  form.forEach((value, key) => entries.push([key, value]));
  for (const [key, value] of entries) {
    if (typeof value === "string") upload.fields[key] = value;
    else upload.file = { name: value.name, type: value.type, bytes: new Uint8Array(await value.arrayBuffer()) };
  }
  return upload;
}

export async function startReceiver(): Promise<Receiver> {
  const spans: SeenSpan[] = [];
  const uploads: SeenUpload[] = [];
  const authorizations: string[] = [];
  let reply: { status: number; body?: unknown } | undefined;
  const server: Server = createServer((request, response) => {
    void (async () => {
      const body = await bodyOf(request);
      authorizations.push(request.headers.authorization ?? "");
      if (request.url?.endsWith("/attachments")) {
        uploads.push(await readUpload(request, body));
        response.writeHead(201, { "content-type": "application/json" }).end("{}");
        return;
      }
      if (reply !== undefined && reply.status >= 400) {
        response.writeHead(reply.status).end();
        return;
      }
      collect(JSON.parse(body.toString("utf-8")) as RawExport, spans);
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(reply?.body ?? {}));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    spans,
    uploads,
    authorizations,
    respondWith: (next) => {
      reply = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function byName(spans: SeenSpan[], name: string): SeenSpan {
  const found = spans.find((span) => span.name === name);
  if (found === undefined) throw new Error(`no span named ${name}: ${spans.map((s) => s.name).join(", ")}`);
  return found;
}
