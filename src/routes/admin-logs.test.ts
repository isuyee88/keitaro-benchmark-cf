// admin-logs.test.ts —— #14 Maintenance → Logs 清理入口。
// 仅 System（rollup_runs）支持清理；Received 转化历史与 Traffic 日志如实 403。
import { describe, it, expect, beforeAll, beforeEach } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { authorization: string };
let DB: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { authorization: `Bearer ${token}` };
});

beforeEach(async () => {
  DB = await createTestD1();
  await DB.prepare("INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at) VALUES (?, ?, ?, ?, ?)")
    .bind("2026-01-01T00:00:00.000Z", 10, 1, null, "2026-01-01T00:05:00.000Z")
    .run();
  await DB.prepare("INSERT INTO rollup_runs (hour_utc, rows, ok, error, updated_at) VALUES (?, ?, ?, ?, ?)")
    .bind("2026-11-01T00:00:00.000Z", 20, 1, null, "2026-11-01T00:05:00.000Z")
    .run();
});

function env() {
  return { DB, ADMIN_JWT_SECRET: SECRET } as any;
}

async function clean(body: unknown, headers = AUTH) {
  return app.request(
    "/api/admin/logs/clean",
    { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) },
    env(),
  );
}

describe("POST /api/admin/logs/clean", () => {
  it("system：删除截止时间之前的 rollup_runs，保留较新的行", async () => {
    const res = await clean({ scope: "system", before: "2026-06-01T00:00:00.000Z" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ ok: true, scope: "system", deleted: 1 });

    const left = await DB.prepare("SELECT hour_utc FROM rollup_runs").all();
    expect(left.results.map((r: any) => r.hour_utc)).toEqual(["2026-11-01T00:00:00.000Z"]);
  });

  it("postbacks / traffic：按真实清理边界返回 403 且不动数据", async () => {
    for (const [scope, error] of [
      ["postbacks", "Received conversion history has no clean API"],
      ["traffic", "Traffic log is stored in Analytics Engine and cannot be deleted; it expires by retention only"],
    ]) {
      const res = await clean({ scope, before: "2026-06-01T00:00:00.000Z" });
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toMatchObject({ ok: false, status: 403, error });
    }
    expect((await DB.prepare("SELECT COUNT(*) AS n FROM rollup_runs").first()).n).toBe(2);
  });

  it("参数校验：未知 scope / 非 ISO before / 坏 JSON → 400", async () => {
    expect((await clean({ scope: "ssl", before: "2026-06-01T00:00:00.000Z" })).status).toBe(400);
    expect((await clean({ scope: "system", before: "yesterday" })).status).toBe(400);
    const bad = await app.request(
      "/api/admin/logs/clean",
      { method: "POST", headers: { ...AUTH, "content-type": "application/json" }, body: "{" },
      env(),
    );
    expect(bad.status).toBe(400);
  });

  it("无 token → 401（全局守卫）", async () => {
    const res = await app.request(
      "/api/admin/logs/clean",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "system", before: "2026-06-01T00:00:00.000Z" }),
      },
      env(),
    );
    expect(res.status).toBe(401);
  });
});

describe("GET /api/admin/logs/system", () => {
  it("returns all admin_logs categories (including postback) and filters by category/action/level/q", async () => {
    await DB.prepare(
      `INSERT INTO admin_logs (category, entity_type, entity_id, action, method, url, status, error, created_at)
       VALUES
         ('click_404', 'campaign_id', '61', 'show_404', 'GET', '/c/61', 404, 'Flow action: show_404', '2026-06-01T10:00:00.000Z'),
         ('click_blocked', 'campaign_id', '61', 'block_redirect', 'GET', 'https://blocked.example', 302, 'Blocked (ip:1.2.3.4)', '2026-06-01T10:01:00.000Z'),
         ('postback', 'campaign_id', '61', 'outbound_fetch', 'GET', 'https://pb.example', 200, NULL, '2026-06-01T10:02:00.000Z'),
         ('postback', NULL, NULL, 'inbound_rejected', 'GET', '/api/postback?key=***', 401, 'invalid postback key', '2026-06-01T10:02:30.000Z'),
         ('cron', NULL, NULL, 'reconciliation', NULL, NULL, NULL, NULL, '2026-06-01T10:03:00.000Z')`,
    ).run();

    const allRes = await app.request(
      "/api/admin/logs/system?until_iso=2026-06-02T00:00:00.000Z",
      { headers: AUTH },
      env(),
    );
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      logs: Array<{ category: string; action: string }>;
      categories: string[];
    };
    expect(allBody.logs.map((l) => `${l.category}:${l.action}`)).toEqual([
      "cron:reconciliation",
      "postback:inbound_rejected",
      "postback:outbound_fetch",
      "click_blocked:block_redirect",
      "click_404:show_404",
    ]);
    expect(allBody.categories).toEqual(["click_404", "click_blocked", "cron", "postback"]);

    const catRes = await app.request(
      "/api/admin/logs/system?until_iso=2026-06-02T00:00:00.000Z&category=postback&action=inbound_rejected",
      { headers: AUTH },
      env(),
    );
    expect(catRes.status).toBe(200);
    const catBody = (await catRes.json()) as { logs: Array<{ category: string; action: string; error: string }> };
    expect(catBody.logs).toEqual([
      expect.objectContaining({ category: "postback", action: "inbound_rejected", error: "invalid postback key" }),
    ]);

    const qRes = await app.request(
      "/api/admin/logs/system?until_iso=2026-06-02T00:00:00.000Z&q=show_404&level=error",
      { headers: AUTH },
      env(),
    );
    expect(qRes.status).toBe(200);
    const qBody = (await qRes.json()) as { logs: Array<{ action: string; status: number }> };
    expect(qBody.logs).toEqual([expect.objectContaining({ action: "show_404", status: 404 })]);
  });
});
