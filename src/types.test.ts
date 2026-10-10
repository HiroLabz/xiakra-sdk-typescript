import { describe, expect, it } from "vitest";
import { CHANNELS, INVOKE_STATUSES } from "./constants";
import type { Channel, InvokeStatus } from "./types";

describe("wire enums", () => {
  it("matches domain/results.InvokeStatus", () => {
    expect([...INVOKE_STATUSES]).toEqual(["completed", "needs_input", "blocked"]);
  });

  it("matches domain/conversation.Channel", () => {
    expect([...CHANNELS]).toEqual(["web_widget", "email", "sms", "api"]);
  });

  it("types the constants as the exported unions", () => {
    const status: InvokeStatus = INVOKE_STATUSES[0];
    const channel: Channel = CHANNELS[0];
    expect([status, channel]).toEqual(["completed", "web_widget"]);
  });
});
