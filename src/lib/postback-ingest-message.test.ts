import { describe, expect, it } from "vitest";
import {
  parsePostbackIngestMessageV1,
  resolvePostbackIngestMode,
  type PostbackIngestMessageV1,
} from "./postback-ingest-message";

const validPayload: PostbackIngestMessageV1 = {
  version: 1,
  messageId: "msg-101",
  receivedAt: "2026-12-21T01:00:00.000Z",
  clickId: "clk-abc123",
  conversionId: "conv-1",
  status: "approved",
  payout: 12.5,
  revenue: 15,
  currency: "USD",
};

describe("postback-ingest-message (zero-zod contract)", () => {
  it("accepts a valid PostbackIngestMessageV1 payload", () => {
    expect(parsePostbackIngestMessageV1(validPayload)).toEqual(validPayload);
  });

  it("rejects missing required fields, wrong version, and non-finite numbers", () => {
    expect(parsePostbackIngestMessageV1(null)).toBeNull();
    expect(parsePostbackIngestMessageV1({ ...validPayload, version: 2 })).toBeNull();
    expect(parsePostbackIngestMessageV1({ ...validPayload, clickId: "" })).toBeNull();
    expect(parsePostbackIngestMessageV1({ ...validPayload, payout: Number.NaN })).toBeNull();
    expect(parsePostbackIngestMessageV1({ ...validPayload, revenue: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it("enforces max string length caps on optional fields", () => {
    expect(parsePostbackIngestMessageV1({ ...validPayload, currency: "X".repeat(17) })).toBeNull();
    expect(parsePostbackIngestMessageV1({ ...validPayload, rawQuery: "a".repeat(4097) })).toBeNull();
  });

  it("resolves POSTBACK_INGEST_MODE with safe sync default", () => {
    expect(resolvePostbackIngestMode("queue")).toBe("queue");
    expect(resolvePostbackIngestMode(" QUEUE ")).toBe("queue");
    expect(resolvePostbackIngestMode("sync")).toBe("sync");
    expect(resolvePostbackIngestMode(undefined)).toBe("sync");
    expect(resolvePostbackIngestMode("invalid")).toBe("sync");
  });
});
