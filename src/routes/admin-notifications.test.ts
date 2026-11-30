// admin-notifications.test.ts —— #541 通知中心：只读聚合 rollup/postback/domain 三类信号。
// 断言点：只聚合失败事实（ok=1 / 成功回传 / unverified 域名不得出现）、按时间降序、
// 上限截断、URL 脱敏、无元数据健康读失败不影响列表。鉴权由 /api/admin/* 中间件统一承担。
import { describe, it, expect, beforeAll, beforeEach } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { headers: { authorization: string } };
let DB: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(async () => {
  DB = await createTestD1();
});

function env() {
  return { DB, ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "test" } as any;
}

async function seed() {
  // rollup：两行失败 + 一行成功（成功不得出现）。
  await DB.prepare(
    `INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at)
     VALUES ('2026-11-28T00:00:00.000Z', 0, 0, 'AE query failed', '2026-11-28T01:05:00.000Z')`,
  ).run();
  await DB.prepare(
    `INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at)
     VALUES ('2026-11-28T01:00:00.000Z', 10, 0, NULL, '2026-11-28T02:05:00.000Z')`,
  ).run();
  await DB.prepare(
    `INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at)
     VALUES ('2026-11-28T02:00:00.000Z', 10, 1, NULL, '2026-11-28T03:05:00.000Z')`,
  ).run();

  // postback outbound：2 行失败（error / HTTP 500）+ 1 行成功（不得出现）+ 1 行 401。
  await DB.prepare(
    `INSERT INTO admin_logs (category, entity_type, entity_id, action, method, url, status, error, latency_ms, created_at)
     VALUES ('postback', 'campaign_id', 'camp-1', 'outbound_fetch', 'POST',
             'https://tracker.example.com/postback?click_id=SECRET&tx=SECRET', 200, 'timeout', 5100,
             '2026-11-28T00:10:00.000Z')`,
  ).run();
  await DB.prepare(
    `INSERT INTO admin_logs (category, entity_type, entity_id, action, method, url, status, error, latency_ms, created_at)
     VALUES ('postback', 'campaign_id', 'camp-2', 'outbound_fetch', 'GET',
             'https://ads.example.net/conv?id=SECRET', 500, NULL, 2500,
             '2026-11-28T00:20:00.000Z')`,
  ).run();
  await DB.prepare(
    `INSERT INTO admin_logs (category, entity_type, entity_id, action, method, url, status, error, latency_ms, created_at)
     VALUES ('postback', 'campaign_id', 'camp-3', 'outbound_fetch', 'GET',
             'https://ok.example.com/conv', 200, NULL, 120,
             '2026-11-28T00:30:00.000Z')`,
  ).run();
  // 非 outbound_fetch 的 401 审计行：不在出站失败口径内，不得出现。
  await DB.prepare(
    `INSERT INTO admin_logs (category, entity_type, entity_id, action, method, url, status, error, latency_ms, created_at)
     VALUES ('postback', 'campaign_id', 'camp-4', 'audit', 'GET',
             'https://logs.example.com/health', 401, NULL, 10,
             '2026-11-28T00:40:00.000Z')`,
  ).run();

  // domains：1 行 fail（未归档）+ 1 行 unverified（不得出现）+ 1 行 fail 但已归档（不得出现）。
  await DB.prepare(
    `INSERT INTO domains (id, hostname, campaign_id, is_primary, check_status, last_checked_at, error_note, archived_at, created_at, updated_at)
     VALUES (1, 'broken.example.com', 'camp-1', 1, 'fail', '2026-11-28T00:50:00.000Z',
             'no A/AAAA records. HTTP/TLS probes are disabled for arbitrary domains.', NULL,
             '2026-11-01T00:00:00.000Z', '2026-11-28T00:50:00.000Z')`,
  ).run();
  await DB.prepare(
    `INSERT INTO domains (id, hostname, campaign_id, is_primary, check_status, last_checked_at, error_note, archived_at, created_at, updated_at)
     VALUES (2, 'ok.example.com', 'camp-1', 0, 'unverified', '2026-11-28T01:00:00.000Z', NULL, NULL,
             '2026-11-01T00:00:00.000Z', '2026-11-28T01:00:00.000Z')`,
  ).run();
  await DB.prepare(
    `INSERT INTO domains (id, hostname, campaign_id, is_primary, check_status, last_checked_at, error_note, archived_at, created_at, updated_at)
     VALUES (3, 'archived.example.com', 'camp-1', 0, 'fail', '2026-11-28T01:10:00.000Z', 'gone', '2026-11-28T02:00:00.000Z',
             '2026-11-01T00:00:00.000Z', '2026-11-28T01:10:00.000Z')`,
  ).run();
}

describe("GET /api/admin/notifications", () => {
  it("只聚合三类失败信号并按 at 降序返回，成功/未探测/归档行不出现", async () => {
    await seed();
    const res = await app.request("/api/admin/notifications", AUTH, env());
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.items).toHaveLength(5); // rollup 2 + postback 2 + domain 1
    expect(body.items.map((i: any) => i.kind)).toEqual(["rollup", "rollup", "domain", "postback", "postback"]);
    const byKind: Record<string, any[]> = {};
    for (const item of body.items) (byKind[item.kind] ??= []).push(item);
    // rollup：error 为 NULL 时 detail 回退到 hour_utc（不伪造成空串）。
    expect(byKind.rollup[1].detail).toContain("AE query failed");
    expect(byKind.rollup[0].detail).toBe("2026-11-28T01:00:00.000Z");
    // postback：URL 脱敏仅留 origin；HTTP 状态与错误可见；成功行不在列表。
    expect(byKind.postback[1].detail).toContain("https://tracker.example.com");
    expect(byKind.postback[1].detail).not.toContain("SECRET");
    expect(byKind.postback[1].detail).toContain("timeout");
    expect(byKind.postback[0].detail).toContain("HTTP 500");
    expect(byKind.postback[0].entity).toEqual({ type: "campaign_id", id: "camp-2" });
    // domain：detail 带主机名与截断错误；entity 可跳转。
    expect(byKind.domain[0].detail).toContain("broken.example.com");
    expect(byKind.domain[0].entity).toEqual({ type: "domain", id: "1" });
    expect(byKind.domain[0].severity).toBe("warning");
  });

  it("limit 参数截断总条数与各类条数，非法参数回退默认 20", async () => {
    await seed();
    const res = await app.request("/api/admin/notifications?limit=4", AUTH, env());
    const body = (await res.json()) as any;
    expect(body.items).toHaveLength(4);
    expect(body.limit).toBe(4);

    const badLimit = await app.request("/api/admin/notifications?limit=0&limit=abc", AUTH, env());
    const badBody = (await badLimit.json()) as any;
    expect(badBody.limit).toBe(20);
    expect(badBody.items).toHaveLength(5);
  });

  it("无任何失败信号时返回空列表（明确空态事实源）", async () => {
    const res = await app.request("/api/admin/notifications", AUTH, env());
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.items).toEqual([]);
  });

  it("每条通知都是只读事实：detail 非空且 at 可解析", async () => {
    await seed();
    const res = await app.request("/api/admin/notifications", AUTH, env());
    const body = (await res.json()) as any;
    for (const item of body.items) {
      expect(item.detail.length).toBeGreaterThan(0);
      expect(Number.isFinite(Date.parse(item.at))).toBe(true);
      expect(["rollup", "postback", "domain"]).toContain(item.kind);
    }
  });
});
