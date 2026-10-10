/**
 * The multipart routes, pinned against what the live API actually parses.
 *
 * Every one of these assertions comes from a real 422 or a real failed ingest: the
 * three document routes are declared with `UploadFile`/`Form(...)`, so a JSON body
 * reaches them as no fields at all, and an upload with no declared mime is stored as
 * `application/octet-stream` and refused by the parser.
 */

import { describe, expect, it, vi } from "vitest";
import { createClient } from "./client";
import {
  CONTENT_TYPE_HEADER,
  DEFAULT_UPLOAD_FILENAME,
  DEFAULT_UPLOAD_MIME,
  END_USER_FIELD,
  FILE_FIELD,
  INSTRUCTIONS_FIELD,
  JSON_CONTENT_TYPE,
  OUTPUT_SCHEMA_FIELD,
  UPLOAD_URL_FIELD,
} from "./constants";
import { createResources } from "./agent-resources";
import type { ClientConfig } from "./http";

const AGENT_ID = "3f1a6c22-0000-4000-8000-000000000001";
const TEXT = "Penguins are flightless birds.";
const FILENAME = "penguins.txt";

function jsonFetch(): ReturnType<typeof vi.fn> {
  return vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
}

function configWith(fetchMock: ReturnType<typeof vi.fn>): ClientConfig {
  return { apiKey: "k", baseUrl: "https://api.test", product: "hiro-console", fetch: fetchMock };
}

function client(fetchMock: ReturnType<typeof vi.fn>) {
  return createClient(configWith(fetchMock));
}

function initOf(fetchMock: ReturnType<typeof vi.fn>): RequestInit {
  return fetchMock.mock.calls[0]?.[1] as RequestInit;
}

function formOf(fetchMock: ReturnType<typeof vi.fn>): FormData {
  const body = initOf(fetchMock).body;
  expect(body).toBeInstanceOf(FormData);
  return body as FormData;
}

function fileOf(form: FormData): File {
  const part = form.get(FILE_FIELD);
  expect(part).toBeInstanceOf(Blob);
  return part as File;
}

describe("document upload", () => {
  it("posts multipart, not JSON — a JSON body is a 422 on every one of these routes", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.add({ file: TEXT, filename: FILENAME });
    expect(initOf(fetchMock).body).toBeInstanceOf(FormData);
  });

  it("lets fetch write the multipart boundary by dropping the JSON content type", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.add({ file: TEXT });
    const headers = initOf(fetchMock).headers as Record<string, string>;
    expect(headers[CONTENT_TYPE_HEADER]).toBeUndefined();
  });

  it("still sends the JSON content type for an ordinary body", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.search("penguins");
    const headers = initOf(fetchMock).headers as Record<string, string>;
    expect(headers[CONTENT_TYPE_HEADER]).toBe(JSON_CONTENT_TYPE);
  });

  it("declares text as text, or the parser refuses the document", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.add({ file: TEXT, filename: FILENAME });
    const part = fileOf(formOf(fetchMock));
    expect(part.type).toBe(DEFAULT_UPLOAD_MIME);
    expect(await part.text()).toBe(TEXT);
  });

  it("names the part `file` and carries the caller's filename", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.add({ file: TEXT, filename: FILENAME });
    expect(fileOf(formOf(fetchMock)).name).toBe(FILENAME);
  });

  it("falls back to a default filename rather than sending none", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.add({ file: TEXT });
    expect(fileOf(formOf(fetchMock)).name).toBe(DEFAULT_UPLOAD_FILENAME);
  });

  it("honours an explicit mime type", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.add({ file: TEXT, mimeType: "text/markdown" });
    expect(fileOf(formOf(fetchMock)).type).toBe("text/markdown");
  });

  it("sends a url as a form field, with no file part", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.add({ url: "https://example.com/a.pdf" });
    const form = formOf(fetchMock);
    expect(form.get(UPLOAD_URL_FIELD)).toBe("https://example.com/a.pdf");
    expect(form.get(FILE_FIELD)).toBeNull();
  });

  it("sends the end user as `end_user`, which is what makes the document private", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.add({ file: TEXT, user: "alice" });
    expect(formOf(fetchMock).get(END_USER_FIELD)).toBe("alice");
  });

  it("uploads into the agent's own corpus from the knowledge namespace", async () => {
    const fetchMock = jsonFetch();
    const resources = createResources(AGENT_ID, configWith(fetchMock));
    await resources.knowledge.add({ file: TEXT, filename: FILENAME });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `https://api.test/v1/agents/${AGENT_ID}/documents`
    );
    expect(initOf(fetchMock).body).toBeInstanceOf(FormData);
  });
});

describe("document extraction", () => {
  it("sends the schema name as a form field beside the file", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.extract({ file: TEXT, schema: "invoice" });
    const form = formOf(fetchMock);
    expect(form.get(OUTPUT_SCHEMA_FIELD)).toBe("invoice");
    expect(fileOf(form).type).toBe(DEFAULT_UPLOAD_MIME);
  });

  it("omits instructions entirely rather than sending an empty field", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.extract({ file: TEXT, schema: "invoice" });
    expect(formOf(fetchMock).get(INSTRUCTIONS_FIELD)).toBeNull();
  });

  it("passes instructions through when given", async () => {
    const fetchMock = jsonFetch();
    await client(fetchMock).documents.extract({
      file: TEXT,
      schema: "invoice",
      instructions: "totals only",
    });
    expect(formOf(fetchMock).get(INSTRUCTIONS_FIELD)).toBe("totals only");
  });
});
