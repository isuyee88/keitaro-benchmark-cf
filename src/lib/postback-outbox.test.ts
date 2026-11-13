import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { writeConversion, type ConversionRecord } from "./conversions";
import { writePostbackConversion } from "./conversions";
import { drainPostbackOutbox } from "./postback-outbox";
import { MAX_POSTBACK_TARGETS } from "./outbound-url";
import { conversionTypesSchema } from "./settings";

const conversion: ConversionRecord = {
  conversionId: "tid-outbox-1",
  clickId: "click-outbox-1",
  campaignId: "1",
  offerId: "2",
  status: "sale",
};

const delivery = {
  url: "https://partner.example/postback?tid=tid-outbox-1",
  method: "POST" as const,
  body: "payout=12.50",
  entityType: "campaign_id" as const,
  entityId: "campaign-outbox-1",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("durable postback outbox", () => {
  it("retains and fails legacy Network callback tasks without sending, including after a manual retry", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [{ ...delivery, entityType: "network_id", entityId: "1" }]);
      expect(await drainPostbackOutbox(db)).toMatchObject({ attempted: 1, failed: 1, delivered: 0 });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await db.prepare("SELECT state, last_error FROM postback_outbox").first()).toMatchObject({
        state: "failed",
        last_error: "callback_reference_not_outbound",
      });
      await db.prepare("UPDATE postback_outbox SET state='pending',attempts=0").run();
      expect(await drainPostbackOutbox(db)).toMatchObject({ failed: 1, delivered: 0 });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });
  it("uses the database clock for default eligibility despite a behind-JavaScript clock", async () => {
    const db = await createTestD1();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    try {
      await writeConversion(db, conversion, [delivery]);
      vi.spyOn(Date, "now").mockReturnValue(Date.parse("2000-01-01T00:00:00Z"));
      expect((await drainPostbackOutbox(db)).attempted).toBe(1);
    } finally {
      db.close();
    }
  });
  it("only claims the requested conversion while leaving unrelated pending work for Cron", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [delivery]);
      await writeConversion(db, { ...conversion, conversionId: "another" }, [delivery]);
      const result = await drainPostbackOutbox(db, { conversionId: "another", maxItems: 3 });
      expect(result.attempted).toBe(1);
      expect(fetchMock.mock.calls[0][1].headers["Idempotency-Key"]).toBe("another:0");
      const original = await db
        .prepare("SELECT state FROM postback_outbox WHERE conversion_id = ?")
        .bind(conversion.conversionId)
        .first();
      expect(original).toMatchObject({ state: "pending" });
    } finally {
      db.close();
    }
  });

  it("does not claim delivery when its background budget has expired", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [delivery]);
      const result = await drainPostbackOutbox(db, { budgetMs: 0 });
      expect(result.attempted).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await db.prepare("SELECT state, attempts FROM postback_outbox").first()).toMatchObject({
        state: "pending",
        attempts: 0,
      });
    } finally {
      db.close();
    }
  });
  it("commits conversion and delivery together and keeps replay idempotent", async () => {
    const db = await createTestD1();
    try {
      const first = await writeConversion(db, conversion, [delivery]);
      const replay = await writeConversion(db, conversion, [delivery]);
      const rows = await db
        .prepare(
          "SELECT conversion_id, target_index, method, url, body, entity_type, entity_id, state FROM postback_outbox",
        )
        .all();

      expect(first.inserted).toBe(true);
      expect(replay.inserted).toBe(false);
      expect(rows.results).toEqual([
        expect.objectContaining({
          conversion_id: conversion.conversionId,
          target_index: 0,
          method: "POST",
          url: delivery.url,
          body: delivery.body,
          entity_type: delivery.entityType,
          entity_id: delivery.entityId,
          state: "pending",
        }),
      ]);
    } finally {
      db.close();
    }
  });

  it("rolls back the conversion if any delivery cannot be persisted", async () => {
    const db = await createTestD1();
    try {
      await expect(
        writeConversion(db, conversion, [delivery, { ...delivery, method: "DELETE" } as never]),
      ).rejects.toThrow();

      const conversions = await db
        .prepare("SELECT conversion_id FROM conversions WHERE conversion_id = ?")
        .bind(conversion.conversionId)
        .all();
      const deliveries = await db
        .prepare("SELECT id FROM postback_outbox WHERE conversion_id = ?")
        .bind(conversion.conversionId)
        .all();

      expect(conversions.results).toHaveLength(0);
      expect(deliveries.results).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("retries a failed delivery after restart and marks it delivered", async () => {
    const db = await createTestD1();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      let now = Date.now() + 60_000;
      await writeConversion(db, conversion, [delivery]);

      const failed = await drainPostbackOutbox(db, { now: () => now, timeoutMs: 25 });
      expect(failed).toMatchObject({ attempted: 1, delivered: 0, deferred: 1 });

      now += 60_000;
      const recovered = await drainPostbackOutbox(db, { now: () => now, timeoutMs: 25 });
      const rows = await db.prepare("SELECT state, attempts, last_status, delivered_at FROM postback_outbox").all();

      expect(recovered).toMatchObject({ attempted: 1, delivered: 1, deferred: 0 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(recovered.results[0]).toMatchObject({
        entityType: delivery.entityType,
        entityId: delivery.entityId,
      });
      expect(fetchMock.mock.calls[0][1]).toMatchObject({
        method: "POST",
        body: delivery.body,
        headers: expect.objectContaining({ "Idempotency-Key": "tid-outbox-1:0" }),
      });
      expect(rows.results[0]).toMatchObject({ state: "delivered", attempts: 2, last_status: 204 });
      expect(rows.results[0].delivered_at).toEqual(new Date(now).toISOString());
    } finally {
      db.close();
    }
  });

  it("reclaims an expired delivery lease after a worker stops", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      await writeConversion(db, conversion, [delivery]);
      await db
        .prepare(
          "UPDATE postback_outbox SET state = 'in_flight', lease_token = 'dead-worker', lease_expires_at = '2026-11-07T23:59:00.000Z', attempts = 1",
        )
        .run();

      const result = await drainPostbackOutbox(db, {
        now: () => Date.parse("2026-11-08T00:00:00.000Z"),
        timeoutMs: 25,
      });

      expect(result).toMatchObject({ attempted: 1, delivered: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  it("moves permanent client errors to a terminal state after one attempt", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      await writeConversion(db, conversion, [delivery]);
      const result = await drainPostbackOutbox(db, { now: () => Date.now() + 60_000 });
      const row = await db.prepare("SELECT state, attempts, last_status FROM postback_outbox").first();

      expect(result).toMatchObject({ attempted: 1, delivered: 0, deferred: 0, failed: 1 });
      expect(row).toMatchObject({ state: "failed", attempts: 1, last_status: 400 });
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      db.close();
    }
  });

  it("stops retrying transient failures after the bounded attempt limit", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      await writeConversion(db, conversion, [delivery]);
      let now = Date.now() + 60_000;
      let result;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        result = await drainPostbackOutbox(db, { now: () => now });
        now += 2 * 60 * 60 * 1000;
      }

      const row = await db.prepare("SELECT state, attempts FROM postback_outbox").first();
      const afterTerminal = await drainPostbackOutbox(db, { now: () => now });

      expect(result).toMatchObject({ attempted: 1, failed: 1, deferred: 0 });
      expect(row).toMatchObject({ state: "failed", attempts: 8 });
      expect(afterTerminal.attempted).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(8);
    } finally {
      db.close();
    }
  });

  it("does not report delivery when its lease was taken over while fetch was pending", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn(async () => {
      await db.prepare("UPDATE postback_outbox SET lease_token = 'replacement-worker' WHERE state = 'in_flight'").run();
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      await writeConversion(db, conversion, [delivery]);
      const result = await drainPostbackOutbox(db, { now: () => Date.now() + 60_000 });
      const row = await db.prepare("SELECT state, lease_token FROM postback_outbox").first();

      expect(result).toMatchObject({ attempted: 1, delivered: 0, deferred: 1 });
      expect(result.results[0]).toMatchObject({ status: 200, queueState: "lease_lost" });
      expect(row).toMatchObject({ state: "in_flight", lease_token: "replacement-worker" });
    } finally {
      db.close();
    }
  });

  it("updates a changed event with the same tid and suppresses an identical replay", async () => {
    const db = await createTestD1();
    try {
      const first = await writePostbackConversion(db, conversion, [delivery]);
      const duplicate = await writePostbackConversion(db, conversion, [delivery]);
      const updated = await writePostbackConversion(db, { ...conversion, payout: 25 }, [delivery]);
      const saved = await db
        .prepare("SELECT payout FROM conversions WHERE conversion_id = ?")
        .bind(conversion.conversionId)
        .first();
      const deliveries = await db
        .prepare("SELECT target_index, entity_type, entity_id FROM postback_outbox ORDER BY target_index")
        .all();

      expect(first).toMatchObject({ inserted: true, changes: 1 });
      expect(duplicate).toMatchObject({ inserted: false, changes: 0 });
      expect(updated).toMatchObject({ inserted: false, changes: 1 });
      expect(saved).toMatchObject({ payout: 25 });
      expect(deliveries.results).toEqual([
        expect.objectContaining({ target_index: 0, entity_type: delivery.entityType, entity_id: delivery.entityId }),
        expect.objectContaining({
          target_index: MAX_POSTBACK_TARGETS,
          entity_type: delivery.entityType,
          entity_id: delivery.entityId,
        }),
      ]);
    } finally {
      db.close();
    }
  });

  it("rejects a status transition that became illegal before the atomic write", async () => {
    const db = await createTestD1();
    const conversionTypes = conversionTypesSchema.parse({}).items;
    try {
      await writePostbackConversion(db, { ...conversion, status: "registration" }, [], conversionTypes);
      await writePostbackConversion(db, { ...conversion, status: "sale" }, [delivery], conversionTypes);

      const staleTransition = await writePostbackConversion(
        db,
        { ...conversion, status: "registration", payout: 25 },
        [delivery],
        conversionTypes,
      );
      const saved = await db
        .prepare("SELECT conversion_type, payout FROM conversions WHERE conversion_id = ?")
        .bind(conversion.conversionId)
        .first();
      const deliveries = await db.prepare("SELECT target_index FROM postback_outbox ORDER BY target_index").all();

      expect(staleTransition).toMatchObject({
        transitionRejected: true,
        currentStatus: "sale",
        changes: 0,
      });
      expect(saved).toMatchObject({ conversion_type: "sale", payout: 0 });
      expect(deliveries.results).toEqual([expect.objectContaining({ target_index: MAX_POSTBACK_TARGETS })]);
    } finally {
      db.close();
    }
  });
});
