/**
 * The two routes that take a file, not JSON.
 *
 * `POST /v1/documents`, `POST /v1/agents/{id}/documents` and
 * `POST /v1/documents/extract` are declared with `UploadFile` + `Form(...)`
 * parameters, so a JSON body reaches them as no fields at all and the API answers
 * 422 (`Provide exactly one of 'file' or 'url'.`) every single time. Building the
 * `FormData` here keeps that shape in one place, and off the caller.
 */

import {
  DEFAULT_UPLOAD_FILENAME,
  DEFAULT_UPLOAD_MIME,
  END_USER_FIELD,
  FILE_FIELD,
  INSTRUCTIONS_FIELD,
  OUTPUT_SCHEMA_FIELD,
  UPLOAD_URL_FIELD,
} from "./constants";

/**
 * One document to ingest: bytes to upload, or a URL for the API to fetch.
 *
 * Exactly one of `file` and `url` — naming both, or neither, is a 400 at the edge.
 */
export type DocumentUpload = {
  /** The bytes to store. A string is sent as a UTF-8 text file. */
  file?: Blob | string;
  /** The name the document is stored under; only meaningful beside `file`. */
  filename?: string;
  /** What the file is; only an untyped `Blob` or a string needs this. */
  mimeType?: string;
  /** A public https URL the API downloads instead of an upload. */
  url?: string;
  /** The caller's own id for the end user this document is private to. */
  user?: string;
};

/** `POST /v1/documents/extract` — pull named fields out of one file, storing nothing. */
export type ExtractRequest = {
  /** The bytes to read. A string is sent as a UTF-8 text file. */
  file: Blob | string;
  /** Names a schema in the agent's `output_schemas` registry. */
  schema: string;
  filename?: string;
  /** What the file is; only an untyped `Blob` or a string needs this. */
  mimeType?: string;
  /** Free-text guidance passed to the extraction model. */
  instructions?: string;
};

function blobOf(file: Blob | string, mimeType?: string): Blob {
  if (typeof file === "string") return new Blob([file], { type: mimeType ?? DEFAULT_UPLOAD_MIME });
  if (mimeType === undefined || file.type !== "") return file;
  return new Blob([file], { type: mimeType });
}

function appendFile(
  form: FormData,
  file: Blob | string,
  filename?: string,
  mimeType?: string
): void {
  form.append(FILE_FIELD, blobOf(file, mimeType), filename ?? DEFAULT_UPLOAD_FILENAME);
}

/** The multipart body for a document ingest. */
export function uploadForm(document: DocumentUpload): FormData {
  const form = new FormData();
  if (document.file !== undefined) {
    appendFile(form, document.file, document.filename, document.mimeType);
  }
  if (document.url !== undefined) form.append(UPLOAD_URL_FIELD, document.url);
  if (document.user !== undefined) form.append(END_USER_FIELD, document.user);
  return form;
}

/** The multipart body for a synchronous extraction. */
export function extractForm(request: ExtractRequest): FormData {
  const form = new FormData();
  appendFile(form, request.file, request.filename, request.mimeType);
  form.append(OUTPUT_SCHEMA_FIELD, request.schema);
  if (request.instructions !== undefined) form.append(INSTRUCTIONS_FIELD, request.instructions);
  return form;
}
