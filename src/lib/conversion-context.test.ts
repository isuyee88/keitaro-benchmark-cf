import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { writeConversion } from "./conversions";
import { drainConversionContexts } from "./conversion-context";
import { buildClickContext } from "./click-context-store";
import { conversionLogQuery, mapConversionRows } from "./conversion-log";

describe("conversion context materialization", () => {
  let db: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    db = await createTestD1();
  });
  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });
  it("writes a durable resolution job atomically and keeps the existing conversion attribution", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1", offerId: "final-offer" });
    expect(await db.prepare("SELECT campaign_id,click_id,state FROM conversion_context_jobs").first()).toEqual({
      campaign_id: "1",
      click_id: "root1",
      state: "pending",
    });
    await writeConversion(db, { conversionId: "c2", clickId: "root1", campaignId: "1", offerId: "final-offer" });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversion_context_jobs").first()).toEqual({ n: 1 });
  });
  it("rolls back the conversion if durable scheduling fails", async () => {
    db.raw.exec(
      "CREATE TRIGGER fail_context BEFORE INSERT ON conversion_context_jobs BEGIN SELECT RAISE(ABORT,'schedule failed'); END;",
    );
    await expect(
      writeConversion(db, { conversionId: "bad", clickId: "root1", campaignId: "1", offerId: "final" }),
    ).rejects.toThrow();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversions").first()).toEqual({ n: 0 });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversion_attribution").first()).toEqual({ n: 0 });
  });
  it("materializes source context once and returns actual fields without copying callback network data", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1", offerId: "final" });
    const context = await buildClickContext({
      clickId: "root1",
      campaignIds: ["1"],
      capturedAt: new Date().toISOString(),
      network: { ip: "2001:db8::99", asn: "48266", city: "City", tlsVersion: "TLSv1.3" },
      client: { xRequestedWith: "client-app" },
      subIds: Array.from({ length: 10 }, (_, i) => `s${i + 1}`),
      dimensions: {},
      rawCf: { asn: 48266 },
    });
    const getContext = vi.fn().mockResolvedValue({ status: "captured", context });
    const env = {
      DB: db,
      CLICK_CONTEXT_DO: { idFromName: (name: string) => name, get: () => ({ getContext }) },
      DOMAIN_CONFIG_CACHE: { get: async () => null },
    };
    const result = await drainConversionContexts(env as never, { allowCollectingData: true });
    expect(result.resolved).toBe(1);
    const q = conversionLogQuery({ sinceISO: "2020-01-01T00:00:00Z", limit: 25 });
    const rows = await db
      .prepare(q.sql)
      .bind(...q.params)
      .all();
    expect(mapConversionRows(rows.results)[0]).toMatchObject({
      offerId: "final",
      contextState: "captured",
      requestContext: { ip: "2001:db8::99", asn: "48266" },
      context: { xRequestedWith: "client-app" },
      subIds: Array.from({ length: 10 }, (_, i) => `s${i + 1}`),
    });
    expect((await drainConversionContexts(env as never, { allowCollectingData: true })).attempted).toBe(0);
  });
  it("does not read a visitor snapshot while collection is disabled", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1", offerId: "final" });
    const get = vi.fn();
    const env = { DB: db, CLICK_CONTEXT_DO: { get } };
    expect(await drainConversionContexts(env as never, { allowCollectingData: false })).toMatchObject({ attempted: 0 });
    expect(get).not.toHaveBeenCalled();
  });
  it("retries late context, claims once under concurrent drains and recovers an expired lease", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1" });
    const context = await buildClickContext({
      clickId: "root1",
      campaignIds: ["1"],
      capturedAt: new Date().toISOString(),
      network: { asn: "123" },
      client: {},
      dimensions: {},
      subIds: [],
    });
    const getContext = vi
      .fn()
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValue({ status: "captured", context });
    const env = { DB: db, CLICK_CONTEXT_DO: { idFromName: (name: string) => name, get: () => ({ getContext }) } };
    expect(await drainConversionContexts(env as never, { allowCollectingData: true })).toMatchObject({
      deferred: 1,
      resolved: 0,
    });
    expect((await db.prepare("SELECT COUNT(*) AS n FROM conversion_click_context").first()).n).toBe(0);
    db.raw.exec(
      "UPDATE conversion_context_jobs SET available_at='2000-01-01T00:00:00Z',lease_token='crashed',lease_until='2000-01-01T00:00:00Z'",
    );
    const results = await Promise.all([
      drainConversionContexts(env as never, { allowCollectingData: true }),
      drainConversionContexts(env as never, { allowCollectingData: true }),
    ]);
    expect(results.reduce((n, result) => n + result.resolved, 0)).toBe(1);
    expect(getContext).toHaveBeenCalledTimes(2);
    expect(await db.prepare("SELECT state,attempts,lease_token FROM conversion_context_jobs").first()).toEqual({
      state: "captured",
      attempts: 2,
      lease_token: null,
    });
  });
  it("does not materialize a snapshot outside the original campaign scopes", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1" });
    const context = await buildClickContext({
      clickId: "root1",
      campaignIds: ["2"],
      capturedAt: new Date().toISOString(),
      network: { asn: "123" },
      client: {},
      dimensions: {},
      subIds: [],
    });
    const env = {
      DB: db,
      CLICK_CONTEXT_DO: {
        idFromName: (name: string) => name,
        get: () => ({ getContext: async () => ({ status: "captured", context }) }),
      },
    };
    await drainConversionContexts(env as never, { allowCollectingData: true });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversion_click_context").first()).toEqual({ n: 0 });
    expect(await db.prepare("SELECT state FROM conversion_context_jobs").first()).toEqual({ state: "not_linked" });
  });
  it("rolls back snapshot and job state together if a materialization batch fails, then retries", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1" });
    const context = await buildClickContext({
      clickId: "root1",
      campaignIds: ["1"],
      capturedAt: new Date().toISOString(),
      network: { asn: "123" },
      client: {},
      dimensions: {},
      subIds: [],
    });
    const env = {
      DB: db,
      CLICK_CONTEXT_DO: {
        idFromName: (name: string) => name,
        get: () => ({ getContext: async () => ({ status: "captured", context }) }),
      },
    };
    db.raw.exec(
      "CREATE TRIGGER fail_context_update BEFORE UPDATE OF state ON conversion_context_jobs WHEN NEW.state='captured' BEGIN SELECT RAISE(ABORT,'failed'); END",
    );
    await expect(drainConversionContexts(env as never, { allowCollectingData: true })).rejects.toThrow();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversion_click_context").first()).toEqual({ n: 0 });
    expect(await db.prepare("SELECT state FROM conversion_context_jobs").first()).toEqual({ state: "pending" });
    db.raw.exec("DROP TRIGGER fail_context_update");
    db.raw.exec("UPDATE conversion_context_jobs SET lease_until='2000-01-01T00:00:00Z'");
    expect(await drainConversionContexts(env as never, { allowCollectingData: true })).toMatchObject({ resolved: 1 });
  });
  it("requires confirmed runtime collection settings before reading raw visitor context", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1" });
    const get = vi.fn();
    const env = { DB: db, DOMAIN_CONFIG_CACHE: { get: async () => null }, CLICK_CONTEXT_DO: { get } };
    await drainConversionContexts(env as never);
    expect(get).not.toHaveBeenCalled();
    expect(await db.prepare("SELECT attempts FROM conversion_context_jobs").first()).toEqual({ attempts: 0 });
  });
  it("applies all five independent Sub filters in SQL before pagination and excludes unknown negatives", async () => {
    const seed = async (n: number, subIds: string[] | null, asn = "123") => {
      await writeConversion(db, { conversionId: `c${n}`, clickId: `root${n}`, campaignId: "1" });
      if (!subIds) return;
      await db
        .prepare(
          `INSERT INTO conversion_click_context(campaign_id,click_id,schema_version,captured_at,expires_at,payload_hash,network_json,client_json,dimensions_json,sub_ids_json,raw_cf_status) VALUES('1',?,1,'2026-01-01T00:00:00Z',${Date.parse("2100-01-01T00:00:00Z")},'hash',?,'{}','{}',?,'absent')`,
        )
        .bind(`root${n}`, JSON.stringify({ asn }), JSON.stringify(subIds))
        .run();
    };
    await seed(
      0,
      Array.from({ length: 10 }, (_, i) => `target-${i + 1}`),
    );
    for (let i = 1; i <= 12; i++)
      await seed(
        i,
        Array.from({ length: 10 }, (_, j) => `other-${j + 1}`),
        "999",
      );
    await seed(13, null);
    const read = async (filters: Parameters<typeof conversionLogQuery>[0]["filters"]) => {
      const q = conversionLogQuery({ sinceISO: "2020-01-01", limit: 5, filters });
      return mapConversionRows(
        (
          await db
            .prepare(q.sql)
            .bind(...q.params)
            .all()
        ).results,
      );
    };
    expect((await read([])).some((row) => row.conversionId === "c0")).toBe(false);
    for (let slot = 1; slot <= 5; slot++) {
      expect(
        (await read([{ field: `subId${slot}`, operator: "EQUALS", values: [`target-${slot}`] }])).map(
          (row) => row.conversionId,
        ),
      ).toEqual(["c0"]);
    }
    const combined = Array.from({ length: 5 }, (_, i) => ({
      field: `subId${i + 1}`,
      operator: "EQUALS" as const,
      values: [`target-${i + 1}`],
    }));
    expect((await read(combined)).map((row) => row.conversionId)).toEqual(["c0"]);
    expect(
      (await read([{ field: "asn", operator: "NOT_EQUALS", values: ["999"] }])).map((row) => row.conversionId),
    ).toEqual(["c0"]);
  });
  it("freezes late context and terminal state changes until the list snapshot is refreshed", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1" });
    db.raw.exec("UPDATE conversion_context_jobs SET created_at='1999-01-01T00:00:00Z'");
    const context = await buildClickContext({
      clickId: "root1",
      campaignIds: ["1"],
      capturedAt: new Date().toISOString(),
      network: { asn: "123" },
      client: {},
      dimensions: {},
      subIds: [],
    });
    const env = {
      DB: db,
      CLICK_CONTEXT_DO: {
        idFromName: (name: string) => name,
        get: () => ({ getContext: async () => ({ status: "captured", context }) }),
      },
    };
    await drainConversionContexts(env as never, { allowCollectingData: true });
    const read = async (snapshot: string) => {
      const q = conversionLogQuery({ sinceISO: "2020-01-01", limit: 5, contextSnapshotISO: snapshot });
      return mapConversionRows(
        (
          await db
            .prepare(q.sql)
            .bind(...q.params)
            .all()
        ).results,
      )[0];
    };
    expect(await read("2000-01-01T00:00:00Z")).toMatchObject({ contextState: "pending", requestContext: {} });
    expect(await read("2100-01-01T00:00:00Z")).toMatchObject({
      contextState: "captured",
      requestContext: { asn: "123" },
    });
    await writeConversion(db, { conversionId: "c2", clickId: "root2", campaignId: "1" });
    db.raw.exec(
      "UPDATE conversion_context_jobs SET state='not_linked',created_at='1999-01-01T00:00:00Z' WHERE click_id='root2'",
    );
    expect(await read("2000-01-01T00:00:00Z")).toMatchObject({ contextState: "pending" });
    await writeConversion(db, { conversionId: "c3", clickId: "root3", campaignId: "1" });
    expect(await read("2000-01-01T00:00:00Z")).toMatchObject({ contextState: "legacy_unknown" });
  });
  it("#281 privacy off: missing snapshots are reported not_collected (privacy), never fake or forever pending", async () => {
    await writeConversion(db, { conversionId: "c1", clickId: "root1", campaignId: "1" });
    const read = async (collecting: boolean) => {
      const q = conversionLogQuery({ sinceISO: "2020-01-01", limit: 5 });
      const rows = await db
        .prepare(q.sql)
        .bind(...q.params)
        .all();
      return mapConversionRows(rows.results, { collecting })[0];
    };
    // collecting=true：队列未决 → 未采集且无隐私原因。
    expect(await read(true)).toMatchObject({
      contextState: "pending",
      contextAvailability: "not_collected",
      contextStateReason: null,
    });
    // collecting=false：缺失快照不会再被回填 → 明确记 privacy_disabled，而不是显示为 pending。
    expect(await read(false)).toMatchObject({
      contextState: "pending",
      contextAvailability: "not_collected",
      contextStateReason: "privacy_disabled",
    });

    // 已落成快照在隐私关闭时仍是诚实「有数据」，不改写既有事实。
    await db.prepare("UPDATE conversion_context_jobs SET state='captured' WHERE click_id='root1'").run();
    await db
      .prepare(
        `INSERT INTO conversion_click_context(campaign_id,click_id,schema_version,captured_at,expires_at,payload_hash,network_json,client_json,dimensions_json,sub_ids_json,raw_cf_status) VALUES('1','root1',1,'2026-01-01T00:00:00Z',${Date.parse("2100-01-01T00:00:00Z")},'hash',?,'{}','{}','[]','absent') ON CONFLICT(campaign_id,click_id) DO NOTHING`,
      )
      .bind(JSON.stringify({ asn: "123" }))
      .run();
    expect(await read(false)).toMatchObject({
      contextState: "captured",
      contextAvailability: "available",
      contextStateReason: null,
      requestContext: { asn: "123" },
    });
  });
  it("#281 single-query materialization returns every row's visitor context without N+1 (no per-row reads)", async () => {
    for (let i = 0; i < 3; i++) {
      await writeConversion(db, { conversionId: `c${i}`, clickId: `root${i}`, campaignId: "1" });
      await db
        .prepare(
          `INSERT INTO conversion_click_context(campaign_id,click_id,schema_version,captured_at,expires_at,payload_hash,network_json,client_json,dimensions_json,sub_ids_json,raw_cf_status) VALUES('1',?,1,'2026-01-01T00:00:00Z',${Date.parse("2100-01-01T00:00:00Z")},'hash',?,?,?,'[]','absent')`,
        )
        .bind(`root${i}`, JSON.stringify({ asn: `${i}00` }), JSON.stringify({ xRequestedWith: `app${i}` }), "{}")
        .run();
    }
    // 结构证据：转换归属与全部访客上下文来自单条 SELECT + LEFT JOIN conversion_click_context，
    // 列表读路径不经 AE/DO，也无逐行回查（无 N+1）。
    const q = conversionLogQuery({ sinceISO: "2020-01-01", limit: 5 });
    expect(q.sql).toContain("LEFT JOIN conversion_click_context");
    expect((q.sql.match(/SELECT/g) ?? []).length).toBe(1);
    const rows = mapConversionRows(
      (
        await db
          .prepare(q.sql)
          .bind(...q.params)
          .all()
      ).results,
      { collecting: true },
    );
    expect(rows.length).toBe(3);
    // 列表按 created_at DESC 返回，按 clickId 对齐期望（不依赖行序）。
    const byClick = new Map(rows.map((row) => [row.clickId, row]));
    for (let i = 0; i < 3; i++) {
      const row = byClick.get(`root${i}`)!;
      expect(row.contextState).toBe("captured");
      expect(row.contextAvailability).toBe("available");
      expect(row.contextStateReason).toBeNull();
      expect(row.requestContext).toEqual({ asn: `${i}00` });
      expect(row.context).toEqual({ xRequestedWith: `app${i}` });
    }
  });
  it("#1198 D12 F4: 读侧过期过滤——未过期上下文返回、过期/边界行不再被当作有效数据消费", async () => {
    // expires_at 是 epoch ms；用显式 expiresAfterMs 让边界确定性可断言（`>` 排他）。
    const cutoffMs = Date.parse("2000-01-01T00:00:00Z");
    const cases: Array<{ click: string; expiresMs: number }> = [
      { click: "root0", expiresMs: Date.parse("2100-01-01T00:00:00Z") }, // 未过期 → 返回
      { click: "root1", expiresMs: Date.parse("1990-01-01T00:00:00Z") }, // 已过期 → 过滤
      { click: "root2", expiresMs: cutoffMs }, // 边界（== now）→ 过滤
    ];
    for (const c of cases) {
      await writeConversion(db, { conversionId: c.click, clickId: c.click, campaignId: "1" });
      await db
        .prepare(
          "INSERT INTO conversion_click_context(campaign_id,click_id,schema_version,captured_at,expires_at,payload_hash,network_json,client_json,dimensions_json,sub_ids_json,raw_cf_status) VALUES('1',?,1,'2026-01-01T00:00:00Z',?,'hash',?,'{}','{}','[]','absent')",
        )
        .bind(c.click, c.expiresMs, JSON.stringify({ asn: "042" }))
        .run();
    }
    const q = conversionLogQuery({ sinceISO: "2020-01-01", limit: 5, expiresAfterMs: cutoffMs });
    expect(q.sql).toContain("x.expires_at > ?");
    const rows = mapConversionRows(
      (
        await db
          .prepare(q.sql)
          .bind(...q.params)
          .all()
      ).results,
      { collecting: true },
    );
    const byClick = new Map(rows.map((r) => [r.clickId, r]));
    expect(byClick.get("root0")).toMatchObject({ contextState: "captured", requestContext: { asn: "042" } });
    // 已过期/边界行的上下文不再泄露给报表：状态非 captured 且 payload 为空。
    expect(byClick.get("root1")?.contextState).not.toBe("captured");
    expect(byClick.get("root1")?.requestContext).toEqual({});
    expect(byClick.get("root2")?.contextState).not.toBe("captured");
    expect(byClick.get("root2")?.requestContext).toEqual({});
  });
});
