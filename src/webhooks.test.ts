import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { SignatureVerificationError, constructEvent } from "./webhooks";

const SECRET = "whsec_test";
const PAYLOAD = JSON.stringify({ id: "evt_1", event_type: "agent.run.completed" });

function sign(timestamp: string, payload: string, secret = SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")}`;
}

describe("constructEvent", () => {
  it("returns the parsed event when the signature matches", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const event = await constructEvent(PAYLOAD, sign(timestamp, PAYLOAD), timestamp, SECRET);
    expect(event).toMatchObject({ id: "evt_1" });
  });

  it("rejects a forged signature", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    await expect(
      constructEvent(PAYLOAD, sign(timestamp, PAYLOAD, "wrong"), timestamp, SECRET)
    ).rejects.toThrow(SignatureVerificationError);
  });

  it("rejects a replayed delivery outside the tolerance window", async () => {
    const stale = String(Math.floor(Date.now() / 1000) - 3600);
    await expect(constructEvent(PAYLOAD, sign(stale, PAYLOAD), stale, SECRET)).rejects.toThrow(
      /timestamp/i
    );
  });

  it("rejects a payload mutated after signing", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = sign(timestamp, PAYLOAD);
    await expect(
      constructEvent(PAYLOAD.replace("evt_1", "evt_2"), signature, timestamp, SECRET)
    ).rejects.toThrow(SignatureVerificationError);
  });

  it("rejects a non-numeric timestamp", async () => {
    await expect(constructEvent(PAYLOAD, sign("x", PAYLOAD), "x", SECRET)).rejects.toThrow(
      SignatureVerificationError
    );
  });

  it("rejects a signature of a different length without throwing on the compare", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    await expect(constructEvent(PAYLOAD, "sha256=short", timestamp, SECRET)).rejects.toThrow(
      SignatureVerificationError
    );
  });

  it("agrees with an independent HMAC implementation on a multi-byte payload", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({ id: "evt_2", blob: "é".repeat(5000) });
    const event = await constructEvent(payload, sign(timestamp, payload), timestamp, SECRET);
    expect(event).toMatchObject({ id: "evt_2" });
  });

  /**
   * C2: `HIRO_WEBHOOK_SECRET` unset in one environment reads as `""`, and a
   * zero-length HMAC key is legal — so the forged delivery below verifies unless
   * verification refuses the blank secret outright. It must fail as this SDK's own
   * error, not as a `DOMException` a receiver answers 500 to.
   */
  it("refuses a blank secret rather than trusting a zero-key HMAC", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const forged = sign(timestamp, PAYLOAD, "");
    for (const secret of ["", "   "]) {
      const caught = await constructEvent(PAYLOAD, forged, timestamp, secret).catch(
        (error: unknown) => error
      );
      expect(caught).toBeInstanceOf(SignatureVerificationError);
      expect((caught as Error).message).toMatch(/secret/i);
    }
  });

  /** I12: a header a receiver never got must be a 400, never a bare TypeError. */
  it.each([
    ["a missing signature", "", "now"],
    ["a missing timestamp", "signed", ""],
  ])("rejects %s as a verification failure", async (_name, signature, timestamp) => {
    const now = String(Math.floor(Date.now() / 1000));
    const caught = await constructEvent(
      PAYLOAD,
      signature === "signed" ? sign(now, PAYLOAD) : signature,
      timestamp === "now" ? now : timestamp,
      SECRET
    ).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(SignatureVerificationError);
  });

  it("rejects a non-ASCII signature without leaking the raw compare error", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    await expect(constructEvent(PAYLOAD, "sha256=café", timestamp, SECRET)).rejects.toThrow(
      SignatureVerificationError
    );
  });

  it("imports no node: builtin, so it runs on Vercel Edge and Cloudflare Workers", async () => {
    const source = await readFile(new URL("webhooks.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from ["']node:/);
  });
});
