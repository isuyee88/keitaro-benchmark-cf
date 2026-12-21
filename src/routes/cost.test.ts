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
      { key: "src-A", clicks: 2, rowCount: 2, costOriginal: 2.5, costCorrected: 1 },
      { key: "src-B", clicks: 1, rowCount: 1, costOriginal: 0, costCorrected: 1 },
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

// #1193 F11：cpv 曾被 parseWritebackBasis 直接 400（更早为 CHECK 冲突 500）；现写 v2 账本并可回读。
describe("#1193 F11：CPV 成本回写", () => {
  it("cpv 回写 200：写 cost_writeback_ledger_v2、审计落库、GET/list 可读", async () => {
    const cpvBody = { ...body, basis: { model: "cpv", staticCost: 0.01, costAuto: false } };
    const res = await post(cpvBody);
    expect(res.status).toBe(200);
    const json: any = await res.json();
    expect(json.ok).toBe(true);
    expect(json.persisted).toBe(true);
    expect(json.auditInserted).toBe(1);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger_v2").first()).n).toBe(1);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger").first()).n).toBe(0);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='cost_writeback'").first()).n).toBe(
      1,
    );

    const one = await get(`/api/admin/cost/writeback?fingerprint=${encodeURIComponent(json.fingerprint)}`);
    expect(one.status).toBe(200);
    const oneJson: any = await one.json();
    expect(oneJson.ledger.basisModel).toBe("cpv");
    expect(oneJson.ledger.totalCorrected).toBe(json.totalCorrected);

    const list = await get("/api/admin/cost/writeback/list?from=2026-11-01T00:00:00Z");
    expect(list.status).toBe(200);
    expect(((await list.json()) as any).items.length).toBe(1);
  });

  it("COST_MODELS 全模型（cpc/cpm/cpv/cpa/fixed）都能落账本：v1=4 行、v2=1 行", async () => {
    const models = ["cpc", "cpm", "cpv", "cpa", "fixed"] as const;
    for (let i = 0; i < models.length; i++) {
      const day = String(i + 1).padStart(2, "0");
      const nextDay = String(i + 2).padStart(2, "0");
      const res = await post({
        ...body,
        fromISO: `2026-11-${day}T00:00:00Z`,
        untilISO: `2026-11-${nextDay}T00:00:00Z`,
        basis: { model: models[i], staticCost: 1, costAuto: false },
      });
      expect(res.status, `model=${models[i]}`).toBe(200);
      expect(((await res.json()) as any).persisted, `model=${models[i]}`).toBe(true);
    }
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger").first()).n).toBe(4);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger_v2").first()).n).toBe(1);
  });

  it("账本写入失败 → 502（不 500、不静默）：返回指纹与审计状态，审计已落库可重试补齐", async () => {
    db.raw.exec("DROP TABLE cost_writeback_ledger_v2");
    const cpvBody = { ...body, basis: { model: "cpv", staticCost: 0.01, costAuto: false } };
    const res = await post(cpvBody);
    expect(res.status).toBe(502);
    const json: any = await res.json();
    expect(json.ok).toBe(false);
    expect(json.status).toBe(502);
    expect(json.error).toContain("retry is idempotent");
    expect(typeof json.fingerprint).toBe("string");
    expect(json.auditInserted).toBe(1);
    expect(json.auditAlreadyPresent).toBe(false);
    // 半写不再静默：审计行存在、账本未落，响应明确告知可幂等重试。
    expect((await db.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='cost_writeback'").first()).n).toBe(
      1,
    );

    // 重试幂等：表恢复后同指纹重发 → 200（不再重复审计，账本补齐）。
    // @ts-expect-error Worker typecheck excludes Node types.
    const { readFileSync } = await import("node:fs");
    // @ts-expect-error Worker typecheck excludes Node types.
    const { fileURLToPath } = await import("node:url");
    const migration = readFileSync(
      fileURLToPath(new URL("../../migrations/0088_cost_ledger_v2.sql", import.meta.url)),
      "utf8",
    );
    db.raw.exec(migration);
    const retry = await post(cpvBody);
    expect(retry.status).toBe(200);
    const retryJson: any = await retry.json();
    expect(retryJson.ok).toBe(true);
    expect(retryJson.persisted).toBe(true);
    expect(retryJson.auditInserted).toBe(0);
    expect(retryJson.auditAlreadyPresent).toBe(true);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM cost_writeback_ledger_v2").first()).n).toBe(1);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category='cost_writeback'").first()).n).toBe(
      1,
    );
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
