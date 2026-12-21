import { describe, expect, it, vi } from "vitest";
import {
  buildPostbackQueuePayload,
  DEFAULT_POSTBACK_INGEST_DELAY_SEC,
  isPostbackQueueModeEnabled,
  MAX_POSTBACK_INGEST_DELAY_SEC,
  resolvePostbackIngestDelaySec,
  tryEnqueuePostbackIngest,
} from "./queue-producer";

describe("postback queue-producer (#1780 DO-RM-2a Slice 2.3d)", () => {
  it("resolves delaySeconds with safe defaults and upper bound clamping", () => {
    expect(resolvePostbackIngestDelaySec(undefined)).toBe(DEFAULT_POSTBACK_INGEST_DELAY_SEC);
    expect(resolvePostbackIngestDelaySec("")).toBe(DEFAULT_POSTBACK_INGEST_DELAY_SEC);
    expect(resolvePostbackIngestDelaySec("-5")).toBe(DEFAULT_POSTBACK_INGEST_DELAY_SEC);
    expect(resolvePostbackIngestDelaySec("abc")).toBe(DEFAULT_POSTBACK_INGEST_DELAY_SEC);
    expect(resolvePostbackIngestDelaySec("0")).toBe(0);
    expect(resolvePostbackIngestDelaySec("15.8")).toBe(15);
    expect(resolvePostbackIngestDelaySec("180")).toBe(180);
    expect(resolvePostbackIngestDelaySec("999")).toBe(MAX_POSTBACK_INGEST_DELAY_SEC);
    expect(resolvePostbackIngestDelaySec("12", 180)).toBe(180);
    expect(resolvePostbackIngestDelaySec("12", 0)).toBe(0);
    expect(resolvePostbackIngestDelaySec("12", 1200)).toBe(MAX_POSTBACK_INGEST_DELAY_SEC);
  });

  it("enables queue mode only when flag is queue and binding exists", () => {
    const fakeQueue = { send: vi.fn() } as unknown as Queue<unknown>;
    expect(isPostbackQueueModeEnabled({ POSTBACK_INGEST_MODE: "sync", POSTBACK_QUEUE: fakeQueue })).toBe(false);
    expect(isPostbackQueueModeEnabled({ POSTBACK_INGEST_MODE: "queue" })).toBe(false);
    expect(isPostbackQueueModeEnabled({ POSTBACK_INGEST_MODE: " QUEUE ", POSTBACK_QUEUE: fakeQueue })).toBe(true);
  });

  it("builds bounded PostbackIngestQueuePayloadV1 messages", () => {
    const msg = buildPostbackQueuePayload({
      clickId: "  clk-123  ",
      messageId: "msg-1",
      receivedAt: "2026-12-21T01:40:00.000Z",
      conversionId: "conv-1",
      status: "approved",
      payout: 12.5,
      revenue: 15,
      currency: "USD",
      rawQuery: "a".repeat(5000),
    });
    expect(msg.version).toBe(1);
    expect(msg.clickId).toBe("clk-123");
    expect(msg.payout).toBe(12.5);
    expect(msg.rawQuery?.length).toBe(4096);
  });

  it("sends to POSTBACK_QUEUE with delaySeconds when enabled and falls back safely on errors", async () => {
    const send = vi.fn(async () => {});
    const queue = { send } as unknown as Queue<unknown>;
    const payload = buildPostbackQueuePayload({ clickId: "clk-ok", messageId: "m-ok" });

    const disabled = await tryEnqueuePostbackIngest({ POSTBACK_INGEST_MODE: "sync", POSTBACK_QUEUE: queue }, payload);
    expect(disabled).toEqual({ enqueued: false, reason: "disabled" });

    const unbound = await tryEnqueuePostbackIngest({ POSTBACK_INGEST_MODE: "queue" }, payload);
    expect(unbound).toEqual({ enqueued: false, reason: "unbound" });

    const ok = await tryEnqueuePostbackIngest(
      { POSTBACK_INGEST_MODE: "queue", POSTBACK_INGEST_DELAY_SEC: "12", POSTBACK_QUEUE: queue },
      payload,
    );
    expect(ok).toEqual({ enqueued: true, messageId: "m-ok", delaySeconds: 12 });
    expect(send).toHaveBeenCalledWith(payload, { delaySeconds: 12 });

    const failingQueue = {
      send: vi.fn(async () => {
        throw new Error("queue_down");
      }),
    } as unknown as Queue<unknown>;
    const failed = await tryEnqueuePostbackIngest(
      { POSTBACK_INGEST_MODE: "queue", POSTBACK_QUEUE: failingQueue },
      payload,
    );
    expect(failed).toEqual({ enqueued: false, reason: "send_failed", error: "queue_down" });
  });
});
