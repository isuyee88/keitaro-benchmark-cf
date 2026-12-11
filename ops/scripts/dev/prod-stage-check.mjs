#!/usr/bin/env node
// prod-stage-check.mjs —— 自动部署（#1196 方向 A）在 GHA runner 内为 strict 发布生成的
// 「local-remote」业务证据检查脚本。
//
// 由 ops/scripts/dev/stage-verify.mjs 通过 `--check ops/scripts/dev/prod-stage-check.mjs` 调用，
// 并以 stage-verify 注入的 LOCAL_STAGE_* 环境变量驱动（LOCAL_STAGE_BASE_URL/HEAD/TREE/EVIDENCE_FILE）。
// 本脚本是**只读**业务验收：针对 stage-verify 传入的 loopback 开发源（vite dev --mode remote，
// 绑定真实的远端 D1/KV/AE），用 ADMIN_USERNAME/ADMIN_PASSWORD 登录拿到 JWT，然后只对
// /api/health、/api/admin/bootstrap、/api/stats/summary 做只读请求；不建、不改、不删任何数据。
//
// 写出的 business 证据与 ops/scripts/dev/local-release-evidence.mjs:validLocalStage 的契约一致：
//   { base, environment:"remote", sourceTree:tree, remoteBindings:true, mocked:false, checks:[{name,status:0}…] }
// 其中 base 必须是 loopback 源（validBase 只认 localhost/127.0.0.1/[::1]），绝不写生产域名。
//
// 安全：凭证从进程环境读取（stage-verify 的 runCheck 透传 process.env），本脚本不打印任何
// token / 口令 / 业务响应体；失败仅输出固定阶段标签或截断错误。

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SHA = /^[a-f0-9]{40}$/;

/** 只读 GET/POST 封装：HTTP 非 2xx 或 JSON 解析失败即判该检查失败；不打印响应体。 */
async function checkedJson(base, path, { method = "GET", body, token } = {}) {
  let response;
  try {
    response = await fetch(base + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error("prod_stage_transport");
  }
  if (!response.ok) throw new Error(`prod_stage_http_${response.status}`);
  let parsed;
  try {
    parsed = await response.json();
  } catch {
    throw new Error("prod_stage_json");
  }
  return parsed;
}

/** 只读业务验收，返回与 strict 证据模型一致的 business record。 */
export async function runProdStageCheck({ base, head, tree, username, password }) {
  const origin = new URL(base);
  assert.ok(
    origin.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) &&
      String(origin.origin) === base &&
      !origin.username &&
      !origin.password &&
      !origin.search &&
      !origin.hash &&
      origin.pathname === "/",
    "prod_stage_loopback_origin",
  );
  assert.ok(SHA.test(head ?? "") && SHA.test(tree ?? ""), "prod_stage_source_identity");

  const checks = [];
  const check = (name) => {
    checks.push({ name, status: 0 });
    return checks[checks.length - 1];
  };

  // 1) 公开健康端点：远程绑定（D1 schema probe）下应 status=ok。
  const health = await checkedJson(base, "/api/health");
  assert.equal(health?.status, "ok", "prod_stage_health");
  check("health");

  // 2) 管理员登录：拿到可复用于 admin 请求的 JWT（远程 worker 用 ADMIN_JWT_SECRET 验签）。
  assert.ok(username && password, "prod_stage_credentials");
  const login = await checkedJson(base, "/api/admin/auth/login", {
    method: "POST",
    body: { username, password },
  });
  assert.equal(login?.ok, true, "prod_stage_login");
  assert.ok(typeof login.token === "string" && /^[A-Za-z0-9._-]+$/.test(login.token), "prod_stage_login_token");
  check("admin-login");
  const token = login.token;

  // 3) 已鉴权管理首屏：一次读到 me/currency/timezone/customMetrics（只读）。
  const bootstrap = await checkedJson(base, "/api/admin/bootstrap", { token });
  assert.equal(bootstrap?.ok, true, "prod_stage_bootstrap");
  assert.ok(
    typeof bootstrap.currency === "string" && typeof bootstrap.timezone === "string",
    "prod_stage_bootstrap_shape",
  );
  check("admin-bootstrap");

  // 4) 只读报表端点：AE 点击 + D1 转化/收入汇总（30 天窗口），只读不写业务数据。
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const summary = await checkedJson(base, `/api/stats/summary?since_iso=${encodeURIComponent(since)}`, { token });
  assert.equal(summary?.ok, true, "prod_stage_readonly_report");
  check("stats-summary-readonly-report");

  return {
    base,
    environment: "remote",
    sourceTree: tree,
    remoteBindings: true,
    mocked: false,
    checks,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const base = process.env.LOCAL_STAGE_BASE_URL;
  const head = process.env.LOCAL_STAGE_HEAD;
  const tree = process.env.LOCAL_STAGE_TREE;
  const file = process.env.LOCAL_STAGE_EVIDENCE_FILE;
  try {
    assert.ok(base && head && tree && file, "prod_stage_required_environment");
    const record = await runProdStageCheck({
      base,
      head,
      tree,
      username: process.env.ADMIN_USERNAME,
      password: process.env.ADMIN_PASSWORD,
    });
    writeFileSync(file, JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ status: 0, checks: record.checks }));
  } catch (error) {
    const label = /^(prod_stage_[a-z0-9_]+)\b/.exec(error?.message ?? "")?.[1] ?? "prod_stage_unavailable";
    console.error(`[prod-stage-check] FAIL ${label}`);
    process.exitCode = 1;
  }
}
