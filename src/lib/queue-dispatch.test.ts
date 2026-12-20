import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { dispatchQueueBatch, isPostbackIngestQueue, POSTBACK_INGEST_QUEUE_NAMES } from "./queue-dispatch";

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

function makeBatch(queue: string, messages: Message<unknown>[] = []): MessageBatch<unknown> {
  return {
    queue,
    messages,
    ackAll: vi.fn(),
    retryAll: vi.fn(),
  } as unknown as MessageBatch<unknown>;
}

const VALID_POSTBACK = {
  version: 1,
  messageId: "msg-dispatch-1",
  receivedAt: "2026-12-20T17:30:00.000Z",
  clickId: "clk-dispatch-1",
  conversionId: "conv-dispatch-1",
  status: "approved",
  payout: 12.5,
  revenue: 15,
  currency: "USD",
};

describe("queue-dispatch (DO-RM-2a Slice 2.3b)", () => {
  it("recognizes production and preview postback ingest queue names", () => {
    expect(POSTBACK_INGEST_QUEUE_NAMES).toEqual(["keitaro-postback-ingest", "keitaro-postback-ingest-preview"]);
    expect(isPostbackIngestQueue("keitaro-postback-ingest")).toBe(true);
    expect(isPostbackIngestQueue("keitaro-postback-ingest-preview")).toBe(true);
    expect(isPostbackIngestQueue("placement-telemetry")).toBe(false);
    expect(isPostbackIngestQueue("")).toBe(false);
  });

  it("routes postback ingest queues to handlePostbackIngestQueue without calling telemetry handler", async () => {
    const msg = makeMessage(VALID_POSTBACK);
    const telemetrySpy = vi.fn().mockResolvedValue(undefined);
    const persistSpy = vi.fn().mockResolvedValue({ ok: true });
    const lookupSpy = vi.fn().mockResolvedValue(new Map());

    await dispatchQueueBatch(makeBatch("keitaro-postback-ingest", [msg]), {} as Env, {
      postback: { lookupAeBatch: lookupSpy, persistMessage: persistSpy },
      handlePlacementTelemetry: telemetrySpy,
    });

    expect(telemetrySpy).not.toHaveBeenCalled();
    expect(lookupSpy).toHaveBeenCalledTimes(1);
    expect(persistSpy).toHaveBeenCalledTimes(1);
    expect(msg.ack).toHaveBeenCalledTimes(1);
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it("routes preview postback queue to handlePostbackIngestQueue", async () => {
    const msg = makeMessage(VALID_POSTBACK);
    const telemetrySpy = vi.fn().mockResolvedValue(undefined);
    const persistSpy = vi.fn().mockResolvedValue({ ok: true });
    const lookupSpy = vi.fn().mockResolvedValue(new Map());

    await dispatchQueueBatch(makeBatch("keitaro-postback-ingest-preview", [msg]), {} as Env, {
      postback: { lookupAeBatch: lookupSpy, persistMessage: persistSpy },
      handlePlacementTelemetry: telemetrySpy,
    });

    expect(telemetrySpy).not.toHaveBeenCalled();
    expect(persistSpy).toHaveBeenCalledTimes(1);
    expect(msg.ack).toHaveBeenCalledTimes(1);
  });

  it("retries valid postback messages when persistence is not yet wired", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const msg = makeMessage(VALID_POSTBACK);

    try {
      await dispatchQueueBatch(makeBatch("keitaro-postback-ingest", [msg]), {} as Env);
      expect(msg.retry).toHaveBeenCalledTimes(1);
      expect(msg.ack).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("preserves existing placement telemetry routing for other queues", async () => {
    const telemetrySpy = vi.fn().mockResolvedValue(undefined);
    const persistSpy = vi.fn().mockResolvedValue({ ok: true });

    await dispatchQueueBatch(makeBatch("keitaro-placement-telemetry", []), {} as Env, {
      postback: { persistMessage: persistSpy },
      handlePlacementTelemetry: telemetrySpy,
    });

    expect(telemetrySpy).toHaveBeenCalledTimes(1);
    expect(persistSpy).not.toHaveBeenCalled();
  });
});
