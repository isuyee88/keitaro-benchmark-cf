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
