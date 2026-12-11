// prod-stage-check.test.mjs —— 只读业务验收检查脚本的单元测试。
// 用内存 HTTP stub 模拟远端 worker 的四类端点，验证：
//   - 全绿时写出与 strict 证据模型一致（validLocalStage 契约）的 business record；
//   - health / login / bootstrap / 报表任一失败都导致检查失败（不复用、不伪造通过）；
//   - 非 loopback 源 / 缺 head-tree 被拒绝。
import { test, expect } from "vitest";
import { createServer } from "node:http";
import { runProdStageCheck } from "./prod-stage-check.mjs";

const HEAD = "a".repeat(40);
const TREE = "b".repeat(40);

function startStub({ healthStatus, denyLogin } = {}) {
  const app = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/health") return send(healthStatus ?? 200, { status: "ok", environment: "prod" });
    if (url.pathname === "/api/admin/auth/login") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const { username, password } = JSON.parse(raw || "{}");
        if (denyLogin || username !== "admin" || password !== "secret") return send(401, { ok: false });
        return send(200, { ok: true, token: "header.payload.signature" });
      });
      return;
    }
    if (url.pathname === "/api/admin/bootstrap") {
      if (!/^Bearer /.test(req.headers.authorization ?? "")) return send(401, { ok: false });
      return send(200, { ok: true, me: { sub: "admin" }, currency: "USD", timezone: "UTC", customMetrics: [] });
    }
    if (url.pathname === "/api/stats/summary") {
      if (!/^Bearer /.test(req.headers.authorization ?? "")) return send(401, { ok: false });
      return send(200, { ok: true, clicks: 0, conversions: 0 });
    }
    return send(404, { ok: false, error: "no route" });
  });
  return app;
}

function listen(app) {
  return new Promise((resolve) => {
    app.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${app.address().port}`));
  });
}
const close = (app) => new Promise((r) => app.close(r));

test("all-green remote checks produce a valid strict business record", async () => {
  const app = startStub();
  const base = await listen(app);
  try {
    const record = await runProdStageCheck({ base, head: HEAD, tree: TREE, username: "admin", password: "secret" });
    expect(record.base).toBe(base);
    expect(record.environment).toBe("remote");
    expect(record.sourceTree).toBe(TREE);
    expect(record.remoteBindings).toBe(true);
    expect(record.mocked).toBe(false);
    expect(record.checks.map((c) => c.name)).toEqual([
      "health",
      "admin-login",
      "admin-bootstrap",
      "stats-summary-readonly-report",
    ]);
    expect(record.checks.length).toBeGreaterThan(0);
    expect(record.checks.every((c) => c.status === 0 && typeof c.name === "string")).toBe(true);
    expect(new Set(record.checks.map((c) => c.name)).size).toBe(record.checks.length);
  } finally {
    await close(app);
  }
});

test("degraded health fails the check", async () => {
  const app = startStub({ healthStatus: 503 });
  const base = await listen(app);
  try {
    await expect(
      runProdStageCheck({ base, head: HEAD, tree: TREE, username: "admin", password: "secret" }),
    ).rejects.toThrow(/prod_stage_health|prod_stage_http/);
  } finally {
    await close(app);
  }
});

test("denied admin login fails the check without producing evidence", async () => {
  const app = startStub({ denyLogin: true });
  const base = await listen(app);
  try {
    await expect(
      runProdStageCheck({ base, head: HEAD, tree: TREE, username: "admin", password: "wrong" }),
    ).rejects.toThrow(/prod_stage_login|prod_stage_http/);
  } finally {
    await close(app);
  }
});

test("non-loopback base and missing head/tree are rejected", async () => {
  await expect(
    runProdStageCheck({ base: "https://p.isuyee.com", head: HEAD, tree: TREE, username: "a", password: "b" }),
  ).rejects.toThrow(/prod_stage_loopback_origin/);
  await expect(
    runProdStageCheck({ base: "http://127.0.0.1:9", head: "", tree: TREE, username: "a", password: "b" }),
  ).rejects.toThrow(/prod_stage_source_identity/);
});
