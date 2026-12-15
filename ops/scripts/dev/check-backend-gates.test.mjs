// check-backend-gates.test.mjs —— #1185 后端单一入口自动约束 audit gate 被动回归。
// 纯函数单测，不触网、不读真实文件系统；用合成 content 验证各扫描/审计逻辑与
// 「异常自愈、独立 gate、汇总报告」行为。无子进程、无副作用。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  auditAdminGuard,
  auditBackend,
  runGate,
  scanAdminRoutesOutsideApp,
  scanClickKernelD1Imports,
  scanD1Bypass,
  scanKvBypass,
  scanWriteWithoutZod,
} from "./check-backend-gates.mjs";

/** 由 [rel, content][] 构造 files Map。 */
function mk(entries) {
  return new Map(entries);
}

const CLEAN_APP =
  'app.use("/api/admin/*", requireAdmin);\napp.route("/api/admin/offers", offers);\napp.route("/api/admin/campaigns", campaigns);';

test("G1: 新代码直接 .prepare() 被拦（非 infra 非测试）", () => {
  const files = mk([
    ["src/routes/evil.ts", '  const stmt = db.prepare("SELECT * FROM x");'],
    ["src/infra/db/index.ts", "  const stmt = db.prepare(sql); // infra 本体放行"],
    ["src/lib/foo.test.ts", '  await db.prepare("x").all(); // 测试桩放行'],
  ]);
  const found = scanD1Bypass(files);
  assert.equal(found.length, 1);
  assert.equal(found[0].file, "src/routes/evil.ts");
  assert.equal(found[0].method, "prepare");
});

test("G1: .batch/.withSession 同样被拦（补充 ESLint 只拦 .prepare 的空档）", () => {
  const files = mk([
    ["src/lib/a.ts", "await db.batch(statements);"],
    ["src/lib/b.ts", '  return db.withSession("first-unconstrained") as T;'],
  ]);
  const found = scanD1Bypass(files);
  assert.deepEqual(new Set(found.map((f) => f.method)), new Set(["batch", "withSession"]));
});

test("G1: 业务层直接 D1 调用被拦，infra session 实现不被误伤", () => {
  const files = mk([
    ["src/lib/click-api-token.ts", '  return db.withSession("first-primary");'],
    ["src/lib/flow-click-ledger-lifetime.ts", "  return db.batch(statements);"],
    ["src/lib/hot-path-session.ts", '  return database.withSession("first-primary") as T;'], // infra 实现，D1_ALLOWED
  ]);
  assert.deepEqual(
    scanD1Bypass(files).map(({ file, method }) => ({ file, method })),
    [
      { file: "src/lib/click-api-token.ts", method: "withSession" },
      { file: "src/lib/flow-click-ledger-lifetime.ts", method: "batch" },
    ],
  );
});

test("G1: backend modules using shared D1 facade pass without suppression", () => {
  const files = mk([
    ["src/lib/click-api-token.ts", '  return dbSession(db, "first-primary");'],
    ["src/lib/flow-click-ledger-lifetime.ts", "  return executeBatch(db, statements);"],
  ]);
  assert.equal(scanD1Bypass(files).length, 0);
});

test("G1: 注释行里出现 .prepare 不误报", () => {
  const files = mk([["src/routes/ok.ts", "// 曾经这里用 db.prepare(...)，现在已改走 infra/db"]]);
  assert.equal(scanD1Bypass(files).length, 0);
});

test("W1: 直接对 KV binding 调方法被报（仅 WARN）；把 binding 当参数传入 helper 不误报", () => {
  const files = mk([
    ["src/routes/a.ts", '  await c.env.DOMAIN_CONFIG_CACHE.get("k");'],
    ["src/lib/b.ts", "  const raw = await readKvJson(env.DOMAIN_CONFIG_CACHE, key); // 走 infra helper，合法"],
    ["src/infra/cache/index.ts", "  await kv.get(key); // infra 本体放行"],
  ]);
  const found = scanKvBypass(files);
  assert.equal(found.length, 1);
  assert.equal(found[0].file, "src/routes/a.ts");
  assert.equal(found[0].binding, "DOMAIN_CONFIG_CACHE");
});

test("G2a: 守卫在路由之前 → pass；缺少守卫 → error", () => {
  assert.equal(
    auditAdminGuard(CLEAN_APP).some((n) => n.level === "error"),
    false,
  );
  const missing = auditAdminGuard('app.route("/api/admin/offers", offers);\n');
  assert.deepEqual(missing.filter((n) => n.level === "error").length, 1);
});

test("G2a: 首个 /api/admin 路由先于守卫注册 → error（未鉴权窗口）", () => {
  const bad =
    'app.route("/api/admin/offers", offers);\napp.use("/api/admin/*", requireAdmin);\napp.route("/api/admin/campaigns", campaigns);';
  assert.ok(auditAdminGuard(bad).some((n) => n.level === "error"));
});

test("G2b: app.ts 之外新挂 /api/admin 路由被拦", () => {
  const files = mk([
    ["src/modules/foo/routes.ts", 'app.route("/api/admin/custom", custom);'],
    ["src/app.ts", CLEAN_APP],
  ]);
  const found = scanAdminRoutesOutsideApp(files);
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 1);
});

test("W2: 写入端点读 req.json() 且无 zod/手写 parse → 列为风险点；有 zod 不报", () => {
  const files = mk([
    ["src/routes/loose.ts", 'router.post("/", async (c) => { const body = await c.req.json(); ... });'],
    [
      "src/routes/strict.ts",
      'import { z } from "zod";\nrouter.post("/", async (c) => { const { data } = schema.safeParse(await c.req.json()); });',
    ],
    ["src/routes/manual.ts", 'router.post("/", async (c) => parseBody(await c.req.json()));'],
  ]);
  const found = scanWriteWithoutZod(files);
  assert.deepEqual(
    found.map((f) => f.file),
    ["src/routes/loose.ts"],
  );
});

test("runGate: 单 gate 抛错只标记失败并截断，不影响另一 gate", () => {
  const ok = runGate("OK", () => ["a"]);
  const bad = runGate("BAD", () => {
    throw new Error("x".repeat(500));
  });
  assert.equal(ok.status, "pass");
  assert.deepEqual(ok.findings, ["a"]);
  assert.equal(bad.status, "failed");
  assert.equal(bad.findings.length, 0);
  assert.ok(bad.error.length <= 201); // 截断：200 字符 + 省略号
});

test("G3: src/core/click-kernel/** 严禁 import D1/infra/db 或触碰 env.DB", () => {
  const files = mk([
    ["src/core/click-kernel/bad-db.ts", 'import { queryOne } from "../../infra/db";'],
    ["src/core/click-kernel/bad-live.ts", 'import { loadLiveClickConfig } from "../../lib/live-click-config";'],
    ["src/core/click-kernel/bad-env.ts", "export const run = (env: any) => env.DB.prepare('SELECT 1');"],
    ["src/core/click-kernel/good.ts", 'import { evaluateFlowFilters } from "../../lib/flow-filter-runtime";'],
    ["src/core/click-kernel/good.test.ts", 'import { queryOne } from "../../infra/db"; // 测试允许'],
  ]);
  const found = scanClickKernelD1Imports(files);
  assert.deepEqual(found.map((f) => f.file).sort(), [
    "src/core/click-kernel/bad-db.ts",
    "src/core/click-kernel/bad-env.ts",
    "src/core/click-kernel/bad-live.ts",
  ]);
});

test("auditBackend: 汇总结构含每 gate 状态、errors/warns/unreadable；干净输入 PASS", () => {
  const files = mk([
    ["src/app.ts", CLEAN_APP],
    ["src/routes/ok.ts", 'import { queryAll } from "../infra/db";'],
    ["src/core/click-kernel/snapshot.ts", 'import { z } from "zod";'],
  ]);
  const result = auditBackend(files);
  assert.equal(result.gates.length, 6);
  assert.equal(result.errors.length, 0);
  assert.equal(result.gates.filter((g) => g.status === "failed").length, 0);
  assert.ok(Array.isArray(result.warns));
  assert.ok(Array.isArray(result.unreadable));
});

test("auditBackend; --strict 下 W1 告警计入失败（errors 不变，但 strict 汇总 flag 打开）", () => {
  const files = mk([
    ["src/app.ts", CLEAN_APP],
    ["src/routes/kv.ts", 'await c.env.IP_DB_CACHE.get("k");'],
  ]);
  const normal = auditBackend(files);
  const strict = auditBackend(files, { strict: true });
  assert.equal(normal.errors.length, 0);
  assert.ok(strict.warns.length >= 1);
  assert.equal(strict.strict, true);
  // strict 只影响 main 的退出码逻辑，不改变 errors 数组本身——由调用方决定是否升级
  assert.equal(strict.errors.length, 0);
});
