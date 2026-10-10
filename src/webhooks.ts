/**
 * Verify a Hiro webhook delivery.
 *
 * Ships in the SDK on purpose: signing without shipping verification leaves every
 * integrator to hand-roll the comparison, and the two mistakes they make — a
 * non-constant-time compare, and skipping the timestamp check — are the two that
 * turn a signed webhook back into an unsigned one.
 *
 * Built on Web Crypto rather than `node:crypto` because the audience that receives
 * these deliveries deploys to Vercel Edge and Cloudflare Workers, where a `node:`
 * import does not build. `crypto.subtle` is present in Node 18+, Deno, Bun,
 * browsers and every edge runtime — but it is async, so verification is too.
 */

import {
  HEX_PAD_WIDTH,
  HEX_RADIX,
  HMAC_ALGORITHM,
  HMAC_HASH,
  HMAC_KEY_USAGES,
  RAW_KEY_FORMAT,
  SIGNATURE_PREFIX,
  SIGNED_PAYLOAD_SEPARATOR,
  WEBHOOK_TOLERANCE_S,
} from "./constants";

const MS_PER_SECOND = 1000;

const BLANK_SECRET_MESSAGE =
  "No webhook signing secret. Verification was asked to trust an empty key, which " +
  "every forged delivery would pass — set the endpoint's signing secret in this " +
  "environment before verifying.";
const BLANK_SIGNATURE_MESSAGE =
  "The delivery carries no signature header. An unsigned request is never a Hiro " +
  "webhook; reject it with a 400 rather than processing it.";
const MISSING_TIMESTAMP_MESSAGE =
  "The delivery carries no timestamp header, so its age cannot be checked.";
const HMAC_UNAVAILABLE = "This runtime refused to compute the webhook's HMAC:";

const encoder = new TextEncoder();

export class SignatureVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignatureVerificationError";
  }
}

type TimingSafeEqual = (a: ArrayBufferView, b: ArrayBufferView) => boolean;

function subtle(): SubtleCrypto {
  const available = globalThis.crypto?.subtle;
  if (available === undefined) {
    throw new SignatureVerificationError(
      "Web Crypto is unavailable in this runtime, so a webhook signature cannot be " +
        "verified. Node 18+, Deno, Bun, browsers and edge runtimes all provide it; " +
        "on older Node, set globalThis.crypto to node:crypto's webcrypto first."
    );
  }
  return available;
}

/**
 * Constant-time byte comparison.
 *
 * Prefers the runtime's own `crypto.subtle.timingSafeEqual` (Cloudflare Workers,
 * Deno) and otherwise accumulates the XOR of every byte — never `===`, which
 * returns on the first differing byte and so leaks the correct prefix.
 */
function equals(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) return false;
  const host = subtle() as SubtleCrypto & { timingSafeEqual?: TimingSafeEqual };
  if (typeof host.timingSafeEqual === "function") {
    return host.timingSafeEqual(left, right);
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  try {
    const key = await subtle().importKey(
      RAW_KEY_FORMAT,
      encoder.encode(secret),
      { name: HMAC_ALGORITHM, hash: HMAC_HASH },
      false,
      HMAC_KEY_USAGES
    );
    const digest = await subtle().sign(HMAC_ALGORITHM, key, encoder.encode(message));
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(HEX_RADIX).padStart(HEX_PAD_WIDTH, "0"))
      .join("");
  } catch (cause) {
    if (cause instanceof SignatureVerificationError) throw cause;
    throw new SignatureVerificationError(
      `${HMAC_UNAVAILABLE} ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
}

/**
 * Refuse a blank secret rather than signing with a zero-length key.
 *
 * `HIRO_WEBHOOK_SECRET` unset in one environment reads as `""`, and HMAC over an
 * empty key is perfectly legal — so every forged delivery would verify, because
 * the signing scheme is public and anyone can compute a zero-key digest.
 */
function assertVerifiable(signature: string, secret: string): void {
  if (typeof secret !== "string" || secret.trim() === "") {
    throw new SignatureVerificationError(BLANK_SECRET_MESSAGE);
  }
  if (typeof signature !== "string" || signature.trim() === "") {
    throw new SignatureVerificationError(BLANK_SIGNATURE_MESSAGE);
  }
}

function assertFresh(timestamp: string, toleranceSeconds: number): void {
  if (typeof timestamp !== "string" || timestamp.trim() === "") {
    throw new SignatureVerificationError(MISSING_TIMESTAMP_MESSAGE);
  }
  const sent = Number(timestamp);
  if (!Number.isFinite(sent)) {
    throw new SignatureVerificationError("Webhook timestamp is not a number.");
  }
  const age = Math.abs(Math.floor(Date.now() / MS_PER_SECOND) - sent);
  if (age > toleranceSeconds) {
    throw new SignatureVerificationError(
      `Webhook timestamp is ${age}s old, outside the ${toleranceSeconds}s tolerance. ` +
        "This is either a replayed delivery or a clock skew problem."
    );
  }
}

/** Verify a delivery and return its parsed body; rejects if anything is off. */
export async function constructEvent<T = unknown>(
  payload: string,
  signature: string,
  timestamp: string,
  secret: string,
  toleranceSeconds: number = WEBHOOK_TOLERANCE_S
): Promise<T> {
  assertVerifiable(signature, secret);
  assertFresh(timestamp, toleranceSeconds);
  const signed = `${timestamp}${SIGNED_PAYLOAD_SEPARATOR}${payload}`;
  const expected = SIGNATURE_PREFIX + (await hmacHex(secret, signed));
  if (!equals(expected, signature)) {
    throw new SignatureVerificationError(
      "Webhook signature does not match. Check you are using this endpoint's own " +
        "signing secret and verifying the raw request body, not a re-serialised object."
    );
  }
  return JSON.parse(payload) as T;
}
