// attribution.test.ts —— M3.4 归因读模型：SQL 模板 + D1 读封装(mock) + 路由。
import { describe, it, expect, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { clickMatchQuery, mapClickRows, readConversionAttribution } from "../lib/attribution";
import { writeConversion } from "../lib/conversions";
import { createTestD1 } from "../lib/testing/sqlite-d1";

// —— SQL 模板断言 ——
describe("attribution.ts SQL 模板（blob1=clickId 回查）", () => {
  it("clickMatchQuery 带 clickId 精确匹配 + 去重键列 + 时间下界", () => {
    const { sql, params } = clickMatchQuery("ck-123", "2026-11-01T00:00:00Z");
    expect(params.clickId).toBe("ck-123");
    expect(params.since).toBe("2026-11-01T00:00:00Z");
    expect(sql).toContain("WHERE blob1 = $clickId");
    expect(sql).toContain("timestamp >= $since"); // Analytics SQL 强制时间下界
    expect(sql).toContain('FROM events.analyticsEngine."keitaro_click_events"');
    expect(sql).toContain("ORDER BY timestamp ASC"); // ts 升序取最早
    expect(sql).toContain("LIMIT 1"); // 单条
    expect(sql).not.toContain("accountTag");
  });

  it("mapClickRows 归一化数值与空字符串", () => {
    const out = mapClickRows([
      {
        clickId: "ck-1",
        campaignId: "camp-1",
        offerId: "offer-1",
        flowId: "flow-1",
        landingId: "landing-1",
        sourceId: "",
        isUnique: "1",
        ts: "2026-11-01T00:00:00Z",
      },
    ]);
    expect(out[0].clickId).toBe("ck-1");
    expect(out[0].isUnique).toBe(1);
    expect(out[0].sourceId).toBeNull(); // 空串 → null
    expect(out[0].ts).toBe("2026-11-01T00:00:00Z");
  });
});

// —— D1 转化归因读封装（M4-gate）——
describe("readConversionAttribution（M4-gate，无写）", () => {
  it("表不存在（M4 前）→ 返回 null，不报错", async () => {
    const db = {
      prepare: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue(undefined), // sqlite_master 探测无行
    };
    const r = await readConversionAttribution(db as unknown as D1Database, "ck-1");
    expect(r).toBeNull();
    // 未尝试查 conversions（探测即断）
    expect((db.prepare as any).mock.calls[0][0]).toContain("sqlite_master");
  });

  it("表已存在（M4 后）→ 读回已入库归因", async () => {
    const db = {
      prepare: vi.fn().mockReturnThis(),
      bind: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue({ c: 1 }),
      all: vi.fn().mockResolvedValue({
        results: [
          {
            clickId: "ck-1",
            campaignId: "camp-1",
            offerId: "offer-1",
            flowId: "flow-1",
            landingId: "landing-1",
            sourceId: "",
          },
        ],
      }),
    };
    const r = await readConversionAttribution(db as unknown as D1Database, "ck-1");
    expect(r).not.toBeNull();
    expect(r![0].offerId).toBe("offer-1");
    expect(r![0].landingId).toBe("landing-1");
    // 落库 SQL（prepare 第二参）带 WHERE click_id = ?（无写）
    const preparedSql = (db.prepare as any).mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(preparedSql).toContain("WHERE click_id = ?");
    expect(preparedSql).not.toContain("INSERT");
  });

  it("真实 SQLite：writeConversion 背书后能读回（sqlite_master 探测列名不能靠 mock 蒙混）", async () => {
    const db = await createTestD1();
    await writeConversion(db, {
      conversionId: "conv-attr-read",
      clickId: "click-attr-read",
      campaignId: "camp-1",
      offerId: "offer-a",
      flowId: "flow-1",
      revenue: 4,
      status: "sale",
    });
    const rows = await readConversionAttribution(db, "click-attr-read");
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({
      clickId: "click-attr-read",
      campaignId: "camp-1",
      offerId: "offer-a",
      flowId: "flow-1",
    });
  });
});

// —— 路由 ——
describe("GET /api/attribution 路由", () => {
  it("缺 clickId → 400", async () => {
    const r = await adminRequest("/api/attribution", {}, { ANALYTICS_SQL: {}, DB: {} });
    expect(r.status).toBe(400);
  });

  it("AE 命中 → 200 + attribution（offer/landing 归属）", async () => {
    const mockQuery = vi.fn().mockResolvedValue({
      data: [
        {
          clickId: "ck-1",
          campaignId: "camp-1",
          offerId: "offer-1",
          flowId: "flow-1",
          landingId: "landing-1",
          sourceId: "",
          isUnique: "1",
          ts: "2026-11-01T00:00:00Z",
        },
      ],
    });
    const db = { prepare: vi.fn().mockReturnThis(), first: vi.fn().mockResolvedValue(undefined) };
    const env = { ANALYTICS_SQL: { query: mockQuery }, DB: db } as any;
    const r = await adminRequest("/api/attribution?clickId=ck-1", {}, env);
    expect(r.status).toBe(200);
    const body: { ok: boolean; matched: boolean; attribution: { offerId: string; landingId: string } } = await r.json();
    expect(body.ok).toBe(true);
    expect(body.matched).toBe(true);
    expect(body.attribution.offerId).toBe("offer-1");
    expect(body.attribution.landingId).toBe("landing-1");
    expect(mockQuery).toHaveBeenCalled();
  });

  it("AE 未命中 → 200 matched=false attribution=null", async () => {
    const mockQuery = vi.fn().mockResolvedValue({ data: [] });
    const db = { prepare: vi.fn().mockReturnThis(), first: vi.fn().mockResolvedValue(undefined) };
    const r = await adminRequest("/api/attribution?clickId=nope", {}, {
      ANALYTICS_SQL: { query: mockQuery },
      DB: db,
    } as any);
    expect(r.status).toBe(200);
    const body: { ok: boolean; matched: boolean; attribution: unknown } = await r.json();
    expect(body.matched).toBe(false);
    expect(body.attribution).toBeNull();
  });

  it("AE 查询抛错 → 502", async () => {
    const mockQuery = vi.fn().mockRejectedValue(new Error("ae down"));
    const r = await adminRequest("/api/attribution?clickId=ck-1", {}, {
      ANALYTICS_SQL: { query: mockQuery },
      DB: {},
    } as any);
    expect(r.status).toBe(502);
  });
});
