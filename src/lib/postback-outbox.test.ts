import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { writeConversion, type ConversionRecord } from "./conversions";
import { writePostbackConversion } from "./conversions";
import { drainPostbackOutbox, MAX_DRAIN_ITEMS } from "./postback-outbox";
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

  it("#629 supersedes an older-version retry once a newer version reached the same target", async () => {
    const db = await createTestD1();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 })) // v0 首发失败（退避）
      .mockResolvedValueOnce(new Response(null, { status: 204 })); // v1 送达
    vi.stubGlobal("fetch", fetchMock);
    try {
      const base = Date.now() + 60_000;
      let now = base;
      await writePostbackConversion(db, conversion, [delivery]); // v0 -> target_index 0
      const first = await drainPostbackOutbox(db, { now: () => now, timeoutMs: 25 });
      expect(first).toMatchObject({ attempted: 1, delivered: 0, deferred: 1 });
      // 同一 tid 的合法修订：新版本任务 target_index = MAX_POSTBACK_TARGETS
      const changed = await writePostbackConversion(db, { ...conversion, status: "rejected" }, [delivery]);
      expect(changed).toMatchObject({ inserted: false, changes: 1 });
      // v1 立即投递；v0 退避中（available_at = base+15s）本轮只处理 v1
      const second = await drainPostbackOutbox(db, {
        now: () => now,
        timeoutMs: 25,
        conversionId: conversion.conversionId,
      });
      expect(second).toMatchObject({ attempted: 1, delivered: 1 });
      // v0 到期后：新版本已 delivered —— 旧状态不得补发覆盖，作废但保留审计
      now += 60_000;
      const third = await drainPostbackOutbox(db, { now: () => now });
      expect(third).toMatchObject({ attempted: 1, delivered: 0, failed: 1 });
      expect(third.results[0]).toMatchObject({ error: "superseded_by_newer_version", entityType: "campaign_id" });
      const rows = await db
        .prepare("SELECT target_index, state, last_error FROM postback_outbox ORDER BY target_index")
        .all();
      expect(rows.results).toEqual([
        expect.objectContaining({ target_index: 0, state: "failed", last_error: "superseded_by_newer_version" }),
        expect.objectContaining({ target_index: MAX_POSTBACK_TARGETS, state: "delivered" }),
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(2); // 旧版本只发出首发（503），重试不再发出
    } finally {
      db.close();
    }
  });

  it("#629 does not reclaim an older version while a newer one is actively in flight", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writePostbackConversion(db, conversion, [delivery]);
      await writePostbackConversion(db, { ...conversion, status: "rejected" }, [delivery]);
      await db
        .prepare(
          "UPDATE postback_outbox SET state='in_flight', lease_token='other-worker', lease_expires_at=? WHERE target_index=?",
        )
        .bind(new Date(Date.now() + 120_000).toISOString(), MAX_POSTBACK_TARGETS)
        .run();
      const drain = await drainPostbackOutbox(db, { now: () => Date.now() + 60_000, timeoutMs: 25 });
      expect(drain).toMatchObject({ attempted: 0 }); // 旧版本被投递中的新版本挡在领取之外
      expect(fetchMock).not.toHaveBeenCalled();
      const v0 = await db.prepare("SELECT state FROM postback_outbox WHERE target_index = 0").first();
      expect(v0).toMatchObject({ state: "pending" });
    } finally {
      db.close();
    }
  });
});

describe("#640 bounded outbox scope (import batch)", () => {
  it("only claims scoped conversions and leaves unrelated due Y pending for Cron", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, { ...conversion, conversionId: "batch-Y" }, [delivery]);
      await writeConversion(db, { ...conversion, conversionId: "batch-X" }, [delivery]);
      const result = await drainPostbackOutbox(db, { conversionIds: ["batch-X"], maxItems: 3 });
      expect(result.attempted).toBe(1);
      expect(fetchMock.mock.calls[0][1].headers["Idempotency-Key"]).toBe("batch-X:0");
      const y = await db
        .prepare("SELECT state, attempts FROM postback_outbox WHERE conversion_id = ?")
        .bind("batch-Y")
        .first();
      expect(y).toMatchObject({ state: "pending", attempts: 0 });
      // Cron 的全局 drain 仍能领取并投递 Y。
      const cronDrain = await drainPostbackOutbox(db);
      expect(cronDrain.attempted).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const yAfter = await db
        .prepare("SELECT state FROM postback_outbox WHERE conversion_id = ?")
        .bind("batch-Y")
        .first();
      expect(yAfter).toMatchObject({ state: "delivered" });
    } finally {
      db.close();
    }
  });

  it("empty conversionIds does zero work without touching the queue", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [delivery]);
      const result = await drainPostbackOutbox(db, { conversionIds: [] });
      expect(result).toMatchObject({ attempted: 0, delivered: 0, failed: 0, deferred: 0 });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await db.prepare("SELECT state, attempts FROM postback_outbox").first()).toMatchObject({
        state: "pending",
        attempts: 0,
      });
    } finally {
      db.close();
    }
  });

  it("rejects invalid, conflicting or oversized scope before any DB I/O", async () => {
    const db = await createTestD1();
    try {
      // 故意传错类型（string 而非 string[]）：运行时拒绝，测试侧用显式断言表达坏输入。
      await expect(drainPostbackOutbox(db, { conversionIds: "nope" as unknown as string[] })).rejects.toThrow(
        /must be an array/,
      );
      await expect(drainPostbackOutbox(db, { conversionId: "single", conversionIds: ["a"] })).rejects.toThrow(
        /mutually exclusive/,
      );
      await expect(drainPostbackOutbox(db, { conversionIds: Array.from({ length: 201 }, () => "x") })).rejects.toThrow(
        /exceeds 200/,
      );
      await expect(drainPostbackOutbox(db, { conversionIds: [""] })).rejects.toThrow(/invalid conversion id/);
      await expect(drainPostbackOutbox(db, { conversionIds: ["x".repeat(513)] })).rejects.toThrow(
        /invalid conversion id/,
      );
      expect(await db.prepare("SELECT COUNT(*) AS n FROM postback_outbox").first()).toMatchObject({ n: 0 });
    } finally {
      db.close();
    }
  });

  it("a bounded batch shares one claim/time budget and leaves overflow pending", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      for (const id of ["cap-1", "cap-2", "cap-3"])
        await writeConversion(db, { ...conversion, conversionId: id }, [delivery]);
      // maxItems 共享一次领取上限，不按 ID 摊派预算。
      const first = await drainPostbackOutbox(db, { conversionIds: ["cap-1", "cap-2", "cap-3"], maxItems: 1 });
      expect(first.attempted).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const pending = await db.prepare("SELECT COUNT(*) AS n FROM postback_outbox WHERE state='pending'").first();
      expect(pending).toMatchObject({ n: 2 });
      const rest = await drainPostbackOutbox(db, { conversionIds: ["cap-1", "cap-2", "cap-3"] });
      expect(rest.attempted).toBe(2);
      expect(
        await db.prepare("SELECT COUNT(*) AS n FROM postback_outbox WHERE state='delivered'").first(),
      ).toMatchObject({ n: 3 });
    } finally {
      db.close();
    }
  });

  it("200 scoped ids with a target each share a single 25-claim cap; overflow recovers via Cron", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const ids: string[] = [];
      const expecting: number = 200;
      for (let i = 0; i < 200; i++) {
        const id = `wide-${i}`;
        ids.push(id);
        await writeConversion(db, { ...conversion, conversionId: id }, [delivery]);
      }
      // 单次受限 drain（10s 预算 + 25 领取上限）：不按 200 个 ID 摊派预算。
      const first = await drainPostbackOutbox(db, { conversionIds: ids, maxItems: MAX_DRAIN_ITEMS, budgetMs: 10000 });
      expect(first.attempted).toBe(MAX_DRAIN_ITEMS);
      expect(fetchMock).toHaveBeenCalledTimes(MAX_DRAIN_ITEMS);
      expect(first.delivered).toBe(MAX_DRAIN_ITEMS);
      const pendingAfter = Number(
        (await db.prepare("SELECT COUNT(*) AS n FROM postback_outbox WHERE state='pending'").first()).n,
      );
      expect(pendingAfter).toBe(expecting - MAX_DRAIN_ITEMS);
      // 未领项由原 global Cron drain 逐 tick 恢复。
      let remaining = pendingAfter;
      let cronTotal = 0;
      while (remaining > 0) {
        const cron = await drainPostbackOutbox(db);
        expect(cron.attempted).toBeLessThanOrEqual(MAX_DRAIN_ITEMS);
        cronTotal += cron.attempted;
        remaining -= cron.attempted;
        if (cron.attempted === 0) break;
      }
      expect(cronTotal).toBe(pendingAfter);
      expect(
        await db.prepare("SELECT COUNT(*) AS n FROM postback_outbox WHERE state='delivered'").first(),
      ).toMatchObject({ n: 200 });
    } finally {
      db.close();
    }
  });

  it("a small bounded clock budget cuts the opportunistic send; unprocessed items recover via Cron", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const ids = ["d-1", "d-2", "d-3", "d-4", "d-5"];
      for (const id of ids) await writeConversion(db, { ...conversion, conversionId: id }, [delivery]);
      // 把预算时钟起点绑定本 fixture 真实写入的 available_at（入队用 SQLite 时钟）。
      const base = await db.prepare("SELECT MIN(available_at) AS a FROM postback_outbox").first();
      // 单调推进时钟：每调用 now() 前移 200ms，预算 500ms → 只切入部分项，其余落在 deadline 后。
      let t = Date.parse(String(base.a));
      const now = () => (t += 200);
      const attempted = await drainPostbackOutbox(db, {
        conversionIds: ids,
        maxItems: MAX_DRAIN_ITEMS,
        budgetMs: 500,
        timeoutMs: 25,
        now,
      });
      expect(attempted.attempted).toBeGreaterThan(0);
      expect(attempted.attempted).toBeLessThan(5); // 预算不使其当次全部送出
      expect(attempted.deferred).toBeGreaterThan(0); // 剩余 HTTP 预算在 deadline 时耗尽
      expect(attempted.delivered).toBe(0);
      // Cron（大预算、越过 30s 退避窗口）恢复全部任务到 delivered，无项滞留 fatal。
      const cronTotal = await drainPostbackOutbox(db, { now: () => t + 35_000 });
      expect(cronTotal.attempted).toBe(5);
      expect(
        await db.prepare("SELECT COUNT(*) AS n FROM postback_outbox WHERE state='delivered'").first(),
      ).toMatchObject({ n: 5 });
      expect(await db.prepare("SELECT COUNT(*) AS n FROM postback_outbox WHERE state='failed'").first()).toMatchObject({
        n: 0,
      });
    } finally {
      db.close();
    }
  });
});
describe("drain resolves deferred postback macros from click context", () => {
  const contextRow = (client: string, subIds: string) => [
    "1",
    "click-outbox-1",
    1,
    "2026-12-07T00:00:00.000Z",
    1730000000000,
    "hash-opaque",
    JSON.stringify({ asn: "1" }),
    client,
    JSON.stringify({}),
    subIds,
    "captured",
  ];
  const insertContext = (db: any, client: string, subIds: string) =>
    db
      .prepare(
        "INSERT INTO conversion_click_context(campaign_id,click_id,schema_version,captured_at,expires_at,payload_hash,network_json,client_json,dimensions_json,sub_ids_json,raw_cf_status) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(...contextRow(client, subIds))
      .run();

  it("resolves {external_id}/{sub_id_1} from conversion_click_context before sending", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [
        {
          url: "https://ad.propellerads.com/conversion.php?aid=1&visitor_id={external_id}&sub={sub_id_1}&tid=PAY-1",
          method: "GET",
          entityType: "source_id",
          entityId: "1",
        },
      ]);
      await insertContext(
        db,
        JSON.stringify({ externalId: "$1153683374880331661" }),
        JSON.stringify(["zone-42", "", "", "", "", "", "", "", "", ""]),
      );
      const res = await drainPostbackOutbox(db, { conversionId: "tid-outbox-1" });
      expect(res.attempted).toBe(1);
      expect(res.delivered).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const called = fetchMock.mock.calls[0][0] as string;
      expect(called).toBe(
        "https://ad.propellerads.com/conversion.php?aid=1&visitor_id=%241153683374880331661&sub=zone-42&tid=PAY-1",
      );
      const row = await db.prepare("SELECT state,last_error FROM postback_outbox").first();
      expect(row).toMatchObject({ state: "delivered" });
    } finally {
      db.close();
    }
  });

  it("defers (does not send) a deferred-macro task when click context is not yet materialized", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [
        {
          url: "https://ad.propellerads.com/conversion.php?visitor_id={external_id}&tid=PAY-1",
          method: "GET",
          entityType: "source_id",
          entityId: "1",
        },
      ]);
      const res = await drainPostbackOutbox(db, { conversionId: "tid-outbox-1" });
      expect(res.attempted).toBe(1);
      expect(res.delivered).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
      const row = await db.prepare("SELECT state,last_error,attempts FROM postback_outbox").first();
      expect(row).toMatchObject({ state: "pending", last_error: "conversion_context_unavailable" });
      expect(Number(row.attempts)).toBe(0);
    } finally {
      db.close();
    }
  });

  it("does not touch tasks without deferred macros when context is absent", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [
        {
          url: "https://partner.example/pb?tid=PAY-1",
          method: "GET",
          entityType: "campaign_id",
          entityId: "1",
        },
      ]);
      const res = await drainPostbackOutbox(db, { conversionId: "tid-outbox-1" });
      expect(res.delivered).toBe(1);
      expect(fetchMock.mock.calls[0][0] as string).toBe("https://partner.example/pb?tid=PAY-1");
    } finally {
      db.close();
    }
  });

  it("falls back to the injected resolver (AE click events) when D1 click context is absent", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [
        {
          url: "https://ad.propellerads.com/conversion.php?aid=1&visitor_id={external_id}&sub={sub_id_1}&tid=PAY-1",
          method: "GET",
          entityType: "source_id",
          entityId: "1",
        },
      ]);
      const fallback = vi.fn(async (clickId: string) =>
        clickId === "click-outbox-1" ? { externalId: "$1153683374880331661", subIds: ["zone-42"] } : null,
      );
      const res = await drainPostbackOutbox(db, { conversionId: "tid-outbox-1", macroContextFallback: fallback });
      expect(fallback).toHaveBeenCalledWith("click-outbox-1");
      expect(res.delivered).toBe(1);
      expect(fetchMock.mock.calls[0][0] as string).toBe(
        "https://ad.propellerads.com/conversion.php?aid=1&visitor_id=%241153683374880331661&sub=zone-42&tid=PAY-1",
      );
    } finally {
      db.close();
    }
  });

  it("resolves the inbound-alias macro {t10} from subIds instead of sending it literally", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [
        {
          url: "https://www.conversionpx.com/?id=1G79&value=0.07&token={t10}",
          method: "GET",
          entityType: "source_id",
          entityId: "198",
        },
      ]);
      const subIds = ["", "", "", "", "", "", "", "", "", "ext-token-10"];
      const res = await drainPostbackOutbox(db, {
        conversionId: "tid-outbox-1",
        macroContextFallback: async () => ({ subIds }),
      });
      expect(res.delivered).toBe(1);
      expect(fetchMock.mock.calls[0][0] as string).toBe(
        "https://www.conversionpx.com/?id=1G79&value=0.07&token=ext-token-10",
      );
      const persisted = (await db.prepare("SELECT state, url FROM postback_outbox").first()) as {
        state: string;
        url: string;
      };
      expect(persisted).toEqual({
        state: "delivered",
        url: "https://www.conversionpx.com/?id=1G79&value=0.07&token=ext-token-10",
      });
    } finally {
      db.close();
    }
  });

  it("never sends an unknown macro literally (defers instead of a 200 that cannot be attributed)", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [
        {
          url: "https://trends.revcontent.com/api/v1/conversion.php?rc_uuid={external_id}&amount=1&api_key={REPLACE}",
          method: "GET",
          entityType: "source_id",
          entityId: "7",
        },
      ]);
      const res = await drainPostbackOutbox(db, {
        conversionId: "tid-outbox-1",
        macroContextFallback: async () => ({ externalId: "rc-uuid-1" }),
      });
      expect(res.delivered).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
      const row = await db.prepare("SELECT state,last_error FROM postback_outbox").first();
      expect(row).toMatchObject({ state: "pending", last_error: "postback_unknown_macro" });
    } finally {
      db.close();
    }
  });

  it("#1746 PR 2.6a: budget-deferred rows advance available_at and record budget_deferred", async () => {
    const db = await createTestD1();
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await writeConversion(db, conversion, [delivery]);
      const base = (await db.prepare("SELECT MIN(available_at) AS a FROM postback_outbox").first()) as { a: string };
      const baseMs = Date.parse(String(base.a));
      let t = baseMs;
      const first = await drainPostbackOutbox(db, { now: () => (t += 200), budgetMs: 250 });
      expect(first).toMatchObject({ attempted: 1, deferred: 1, delivered: 0 });
      const row = (await db
        .prepare("SELECT state, attempts, last_error, available_at FROM postback_outbox")
        .first()) as { state: string; attempts: number; last_error: string; available_at: string };
      expect(row).toMatchObject({ state: "pending", attempts: 0, last_error: "budget_deferred" });
      expect(Date.parse(row.available_at)).toBeGreaterThanOrEqual(baseMs + 30_000);
      expect(first.results[0].nextAttemptAt).toBe(row.available_at);
      const immediate = await drainPostbackOutbox(db, { now: () => t + 1_000, budgetMs: 5_000 });
      expect(immediate.attempted).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });
});
