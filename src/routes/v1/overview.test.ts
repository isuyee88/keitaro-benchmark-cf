// src/routes/v1/overview.test.ts —— 对外只读端点：API key 鉴权 + 响应形状（非敏感只读汇总）。
import { describe, it, expect, vi, afterEach } from "vitest";

import { app } from "../../app";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import { generateApiKey, hashApiKey } from "../../lib/api-key-auth";
import { startOfReportDay } from "../../lib/time";

async function dbWithKey() {
  const db = await createTestD1();
  const { token, keyPrefix } = generateApiKey();
  const keyHash = await hashApiKey(token);
  await db
    .prepare("INSERT INTO external_api_keys (id, name, scope, key_hash, key_prefix, created_by) VALUES (?,?,?,?,?,?)")
    .bind("k1", "overview", "read:overview", keyHash, keyPrefix, "admin")
    .run();
  return { db, token };
}

describe("GET /api/v1/overview", () => {
  it("缺 key / 无效 key → 401", async () => {
    const { db } = await dbWithKey();
    const noAuth = await app.request("/api/v1/overview", {}, { DB: db } as any);
    expect(noAuth.status).toBe(401);

    const bad = await app.request(
      "/api/v1/overview",
      { headers: { authorization: `Bearer trk_live_${"0".repeat(64)}` } },
      { DB: db } as any,
    );
    expect(bad.status).toBe(401);
  });

  it("被撤销 key → 401", async () => {
    const { db, token } = await dbWithKey();
    await db
      .prepare("UPDATE external_api_keys SET revoked_at = ? WHERE id = 'k1'")
      .bind(new Date().toISOString())
      .run();
    const r = await app.request("/api/v1/overview", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as any);
    expect(r.status).toBe(401);
  });

  it("已过期 key → 401", async () => {
    const { db, token } = await dbWithKey();
    await db
      .prepare("UPDATE external_api_keys SET expires_at = ? WHERE id = 'k1'")
      .bind("2000-01-01T00:00:00.000Z")
      .run();
    const r = await app.request("/api/v1/overview", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as any);
    expect(r.status).toBe(401);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("有效 key → 200，返回非敏感只读汇总形状", async () => {
    const { db, token } = await dbWithKey();
    const hour = startOfReportDay(Date.now(), "Asia/Shanghai");
    await db
      .prepare(
        "INSERT INTO click_stats_hourly (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(hour, "", "", "", "", "", "", "", "", "", "", 5, 3, hour)
      .run();
    await db.prepare("INSERT INTO campaigns (id, name, state) VALUES (?,?,?)").bind(1, "c", "active").run();
    await db
      .prepare("INSERT INTO conversions (conversion_id, click_id, status) VALUES (?,?,?)")
      .bind("x1", "ck1", "approved")
      .run();

    const r = await app.request("/api/v1/overview", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as any);
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.ok).toBe(true);
    expect(body.scope).toBe("read:overview");
    expect(body.timezone).toBe("Asia/Shanghai");
    expect(typeof body.generated_at).toBe("string");
    expect(body.summary).toMatchObject({
      total_clicks: 5,
      total_uniques: 3,
      today_clicks: 5,
      active_campaigns: 1,
      approved_conversions: 1,
    });
    // 不暴露敏感字段
    expect(body.summary).not.toHaveProperty("payout");
    expect(body.summary).not.toHaveProperty("revenue");
    expect(body).not.toHaveProperty("admin");
  });

  it("按 reportTimezone（默认 Asia/Shanghai）与 ?timezone= 覆写对齐今日窗口，非法 timezone → 400", async () => {
    vi.useFakeTimers();
    // 2026-12-19T18:00:00Z = 北京时间 2026-12-20 02:00，北京今日起点 = 2026-12-19T16:00:00.000Z，UTC 今日起点 = 2026-12-19T00:00:00.000Z
    vi.setSystemTime(new Date("2026-12-19T18:00:00.000Z"));
    const { db, token } = await dbWithKey();
    await db
      .prepare(
        "INSERT INTO click_stats_hourly (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind("2026-12-19T10:00:00.000Z", "", "", "", "", "", "", "", "", "", "", 10, 8, "2026-12-19T10:00:00.000Z")
      .run();
    await db
      .prepare(
        "INSERT INTO click_stats_hourly (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser, clicks, uniques, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind("2026-12-19T17:00:00.000Z", "", "", "", "", "", "", "", "", "", "", 7, 5, "2026-12-19T17:00:00.000Z")
      .run();

    const shRes = await app.request("/api/v1/overview", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as any);
    expect(shRes.status).toBe(200);
    const shBody: any = await shRes.json();
    expect(shBody.timezone).toBe("Asia/Shanghai");
    expect(shBody.summary.today_clicks).toBe(7);

    const utcRes = await app.request(
      "/api/v1/overview?timezone=UTC",
      { headers: { authorization: `Bearer ${token}` } },
      { DB: db } as any,
    );
    expect(utcRes.status).toBe(200);
    const utcBody: any = await utcRes.json();
    expect(utcBody.timezone).toBe("UTC");
    expect(utcBody.summary.today_clicks).toBe(17);

    const badRes = await app.request(
      "/api/v1/overview?timezone=Mars/Olympus",
      { headers: { authorization: `Bearer ${token}` } },
      { DB: db } as any,
    );
    expect(badRes.status).toBe(400);
  });
});
