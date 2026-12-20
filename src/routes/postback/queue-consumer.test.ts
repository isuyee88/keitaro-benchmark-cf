import { describe, expect, it, vi } from "vitest";
import type { Env } from "../../types";
import {
  buildBatchedAeClickLookupQuery,
  handlePostbackIngestQueue,
  POSTBACK_QUEUE_BATCH_MAX_SIZE,
  type PostbackAeLookupRow,
  type PostbackIngestMessageV1,
} from "./queue-consumer";

function makeMessage(body: unknown) {
  return {
    id: `m-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date(),
    body,
    attempts: 1,
    ack: vi.fn(),
    retry: vi.fn(),
  } as unknown as Message<unknown>;
}

function makeBatch(messages: Message<unknown>[], queue = "keitaro-postback-ingest"): MessageBatch<unknown> {
  return {
    queue,
    messages,
    ackAll: vi.fn(),
    retryAll: vi.fn(),
  } as unknown as MessageBatch<unknown>;
}

function makePayload(index: number): PostbackIngestMessageV1 {
  return {
    version: 1,
    messageId: `msg-${index}`,
    receivedAt: "2026-12-20T15:00:00.000Z",
    clickId: `clk-${index}`,
    conversionId: `conv-${index}`,
    status: "approved",
    payout: 35,
    revenue: 40,
    currency: "USD",
  };
}

describe("postback queue-consumer (DO-RM-2a Slice 2.3)", () => {
  it("builds a single parameterized batched AE SQL query capped at 50 unique click IDs", () => {
    const ids = Array.from({ length: 60 }, (_, i) => `clk-${i}`);
    const query = buildBatchedAeClickLookupQuery(["clk-0", ...ids], "production", "2026-09-20T00:00:00.000Z");
    expect(query.sql).toContain('events.analyticsEngine."keitaro_click_events"');
    expect(query.sql).toContain("LIMIT 50");
    expect(query.params.id0).toBe("clk-0");
    expect(query.params.id49).toBe("clk-49");
    expect(query.params.id50).toBeUndefined();
    expect(query.params.since).toBe("2026-09-20T00:00:00.000Z");
  });

  it("acks invalid payloads immediately and runs 1 AE lookup for valid messages", async () => {
    const invalidMsg = makeMessage({ bad: true });
    const validMsg1 = makeMessage(makePayload(1));
    const validMsg2 = makeMessage(makePayload(2));

    const lookupAeBatch = vi.fn(async (_env: Env, clickIds: readonly string[]) => {
      expect(clickIds).toEqual(["clk-1", "clk-2"]);
      const map = new Map<string, PostbackAeLookupRow>();
      map.set("clk-1", { click_id: "clk-1", campaign_id: "c1", offer_id: "o1" });
      return map;
    });
    const persistMessage = vi.fn(
      async (_env: Env, msg: PostbackIngestMessageV1, _aeRow: PostbackAeLookupRow | null) => {
        if (msg.clickId === "clk-2") return { ok: false as const, retryable: true, error: "transient_d1" };
        return { ok: true as const };
      },
    );

    const res = await handlePostbackIngestQueue(makeBatch([invalidMsg, validMsg1, validMsg2]), {} as Env, {
      lookupAeBatch,
      persistMessage,
    });

    expect(res).toEqual({ acked: 1, retried: 1, invalid: 1 });
    expect(invalidMsg.ack).toHaveBeenCalledTimes(1);
    expect(validMsg1.ack).toHaveBeenCalledTimes(1);
    expect(validMsg2.retry).toHaveBeenCalledTimes(1);
    expect(lookupAeBatch).toHaveBeenCalledTimes(1);
  });

  it("chunks AE lookups into batches of at most 50 messages", async () => {
    const messages = Array.from({ length: POSTBACK_QUEUE_BATCH_MAX_SIZE + 5 }, (_, i) => makeMessage(makePayload(i)));
    const lookupAeBatch = vi.fn(async () => new Map<string, PostbackAeLookupRow>());
    const persistMessage = vi.fn(async () => ({ ok: true as const }));

    const res = await handlePostbackIngestQueue(makeBatch(messages), {} as Env, {
      lookupAeBatch,
      persistMessage,
    });

    expect(res).toEqual({ acked: 55, retried: 0, invalid: 0 });
    expect(lookupAeBatch).toHaveBeenCalledTimes(2);
  });
});
