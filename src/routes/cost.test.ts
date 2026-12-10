// cost.test.ts —— #135 成本回写路由（幂等 / 校验 / 审计 / 账本，TDD）。
// 注意：生产由 app.ts 的 /api/admin/* requireAdmin 全局守卫覆盖；本测试用本地小 Hono
// app 复刻（app.ts 正在改造，勿依赖全局注册）。
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { Hono } from "hono";

import { requireAdmin } from "../lib/auth";
import { signJwt } from "../lib/jwt";
import { cost } from "./cost";

const SECRET = "test-admin-secret-0123456789abcdef";
let AUTH: { authorization: string };

function makeApp(_db: unknown) {
  const a = new Hono<{ Bindings: any }>();
  a.use("*", requireAdmin);
  a.route("/api/admin/cost", cost);
  return a;
}

let db: Awaited<ReturnType<typeof import("../lib/testing/sqlite-d1").createTestD1>>;
let local: ReturnType<typeof makeApp>;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { authorization: `Bearer ${token}` };
});

beforeEach(async () => {
  const { createTestD1 } = await import("../lib/testing/sqlite-d1");
  db = await createTestD1();
  local = makeApp(db);
});
afterEach(() => db.close());

const body = {
  fromISO: "2026-11-01T00:00:00Z",
  untilISO: "2026-11-02T00:00:00Z",
  basis: { model: "cpc", staticCost: 1, costAuto: false },
  source: "static",
  skipBotCost: true,
  clicks: [
    { clickId: "c1", isBot: false, originalCost: 0.5, key: "src-A" },
    { clickId: "c2", isBot: true, originalCost: 2, key: "src-A" },
    { clickId: "c3", isBot: false, originalCost: 0, key: "src-B" },
  ],
};

const env = () => ({ DB: db, ADMIN_JWT_SECRET: SECRET });

async function post(p: unknown, headers = AUTH) {
  return local.request(
    "/api/admin/cost/writeback",
    { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(p) },
    env(),
  );
}
const get = (path: string, headers = AUTH) => local.request(path, { method: "GET", headers }, env());

describe("POST /api/admin/cost/writeback", () => {
  it("成功：账本落库 + admin_logs 审计 + 返回 aggregate", async () => {
    const res = await post(body);
    expect(res.status).toBe(200);
    const json: any = await res.json();
    expect(json.ok).toBe(true);
    expect(json.auditInserted).toBe(1);
    expect(json.persisted).toBe(true);
    // src-A 去掉 bot 后成本 1；src-B 1
    expect(json.aggregate).toEqual([
      { key: "src-A", clicks: 2, costOriginal: 2.5, costCorrected: 1 },
      { key: "src-B", clicks: 1, costOriginal: 0, costCorrected: 1 },
    ]);
    // 账本一行
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger").first()).n).toBe(1);
    // 审计一行
    expect((await db.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='cost_writeback'").first()).n).toBe(
      1,
    );
  });

  it("幂等：同 scope 同口径重复提交 → auditInserted=0、账本仍一行", async () => {
    const r1 = await post(body);
    const r2 = await post(body);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const j2: any = await r2.json();
    expect(j2.auditInserted).toBe(0);
    expect(j2.persisted).toBe(false);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger").first()).n).toBe(1);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='cost_writeback'").first()).n).toBe(
      1,
    );
    // 结果恒同（不重复累加）
    expect(j2.aggregate).toEqual(((await r1.json()) as any).aggregate);
  });

  it("operator 取自鉴权 sub（审计的『谁』不被请求体伪造）", async () => {
    const res = await post(body);
    const json: any = await res.json();
    const row = (await db
      .prepare("SELECT operator FROM cost_writeback_ledger WHERE basis_fingerprint=?")
      .bind(json.fingerprint)
      .first()) as any;
    expect(row.operator).toBe("admin");
  });

  it("参数校验 → 400（非法 fromISO / until 早于 from / 未知 source / explicit 缺值 / clicks 空）", async () => {
    expect((await post({ ...body, fromISO: "yesterday" })).status).toBe(400);
    expect((await post({ ...body, fromISO: "2026-11-02T00:00:00Z", untilISO: "2026-11-01T00:00:00Z" })).status).toBe(
      400,
    );
    expect((await post({ ...body, basis: { model: "cpv", staticCost: 0.01, costAuto: false } })).status).toBe(400);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='cost_writeback'").first()).n).toBe(
      0,
    );
    expect((await post({ ...body, source: "arbitrary" })).status).toBe(400);
    expect((await post({ ...body, source: "explicit" })).status).toBe(400); // explicitCost 缺
    expect((await post({ ...body, clicks: [] })).status).toBe(400);
    const badJson = await local.request(
      "/api/admin/cost/writeback",
      { method: "POST", headers: { ...AUTH, "content-type": "application/json" }, body: "{" },
      env(),
    );
    expect(badJson.status).toBe(400);
  });

  it("无 token → 401（app.ts 全局守卫语义，生产即此）", async () => {
    const res = await local.request(
      "/api/admin/cost/writeback",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      env(),
    );
    expect(res.status).toBe(401);
  });
});

describe("只读查询端点", () => {
  it("GET /writeback?fingerprint= → 回读账本行", async () => {
    const postRes = await post(body);
    const { fingerprint } = (await postRes.json()) as { fingerprint: string };
    const res = await get(`/api/admin/cost/writeback?fingerprint=${encodeURIComponent(fingerprint)}`);
    expect(res.status).toBe(200);
    const json: any = await res.json();
    expect(json.ok).toBe(true);
    expect(json.ledger.basisFingerprint).toBe(fingerprint);
  });

  it("GET /writeback/list → 按时段列出账本", async () => {
    await post(body);
    const res = await get("/api/admin/cost/writeback/list?from=2026-11-01T00:00:00Z");
    expect(res.status).toBe(200);
    const json: any = await res.json();
    expect(json.items.length).toBe(1);
  });
});
