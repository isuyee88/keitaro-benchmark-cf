// reconciliation.test.mjs —— ops 独立对账脚本的纯逻辑用例（node:test，与本仓 ops 脚本测试同模式）。
// 运行：node --test ops/scripts/prod/reconciliation.test.mjs
// 覆盖：fixture 正常/超阈值差异、报告结构与 exit 语义、配置解析。REST 端点不触网（纯函数层）。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildWindow,
  decideExitCode,
  evaluateClickRollup,
  evaluateConversionLedger,
  evaluateOutboxViolations,
  extractJsoncValue,
  parseDevVars,
} from "./reconciliation.mjs";

const WINDOW = { from: "2026-11-14T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z" };

test("I1: 正常账本与报表口径一致 → pass", () => {
  const result = evaluateConversionLedger(
    [
      { day: "2026-11-14", status: "approved", conversionType: "sale", capacityCounted: 1, count: 10, revenue: 100 },
      { day: "2026-11-14", status: "rejected", conversionType: "rejected", capacityCounted: 1, count: 3, revenue: 0 },
      { day: "2026-11-14", status: "approved", conversionType: "lead", capacityCounted: 0, count: 4, revenue: 40 },
    ],
    [{ day: "2026-11-14", conversions: 14, rejected: 3, revenue: 140 }],
    WINDOW,
  );
  assert.equal(result.pass, true);
  assert.deepEqual(result.diffBuckets, []);
});

test("I1: 报表 SQL 漂移 → fail 且差异桶带归因", () => {
  const result = evaluateConversionLedger(
    [
      { day: "2026-11-14", status: "approved", conversionType: "sale", capacityCounted: 1, count: 10, revenue: 100 },
      { day: "2026-11-14", status: "rejected", conversionType: "rejected", capacityCounted: 1, count: 3, revenue: 0 },
    ],
    [{ day: "2026-11-14", conversions: 8, rejected: 4, revenue: 100 }],
    WINDOW,
  );
  assert.equal(result.pass, false);
  const diff = result.diffBuckets.find((d) => d.metric === "conversions");
  assert.equal(diff.expected, 10);
  assert.equal(diff.actual, 8);
  assert.match(diff.attribution, /status/);
});

test("I2: 违规行（failed 无 last_error / 僵死 in_flight）→ fail", () => {
  const result = evaluateOutboxViolations(
    [
      {
        id: 1,
        conversion_id: "c1",
        target_index: 0,
        state: "failed",
        reason: "failed_without_last_error",
        lease_expires_at: null,
        last_error: null,
      },
      {
        id: 2,
        conversion_id: "c2",
        target_index: 0,
        state: "in_flight",
        reason: "stale_lease",
        lease_expires_at: "2026-11-14T00:00:00.000Z",
        last_error: null,
      },
    ],
    { pending: 1, in_flight: 1, delivered: 5, failed: 1 },
  );
  assert.equal(result.pass, false);
  assert.equal(result.violations.length, 2);
});

test("I3: 差异率在阈值内 → pass；超阈值 → fail", () => {
  const ok = evaluateClickRollup({
    window: WINDOW,
    aeClicks: 1000,
    d1Clicks: 980,
    rollupFailedHours: 0,
    withinRetention: true,
  });
  assert.equal(ok.pass, true);
  const bad = evaluateClickRollup({
    window: WINDOW,
    aeClicks: 1000,
    d1Clicks: 900,
    rollupFailedHours: 0,
    withinRetention: true,
    threshold: 0.05,
  });
  assert.equal(bad.pass, false);
  assert.equal(bad.diffRatio, 0.1);
  const zero = evaluateClickRollup({
    window: WINDOW,
    aeClicks: 0,
    d1Clicks: 0,
    rollupFailedHours: 0,
    withinRetention: true,
  });
  assert.equal(zero.pass, true);
  assert.equal(zero.diffRatio, 0);
  const skipped = evaluateClickRollup({
    window: WINDOW,
    aeClicks: 0,
    d1Clicks: 999,
    rollupFailedHours: 0,
    withinRetention: false,
  });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.pass, true);
  const failedHours = evaluateClickRollup({
    window: WINDOW,
    aeClicks: 100,
    d1Clicks: 100,
    rollupFailedHours: 1,
    withinRetention: true,
  });
  assert.equal(failedHours.pass, false);
});

test("exit 语义：全过=0，任一失败=1，结构损坏=2", () => {
  const okReport = {
    i1: { pass: true },
    i2: { pass: true },
    i3: { pass: true },
  };
  assert.equal(decideExitCode(okReport), 0);
  assert.equal(decideExitCode({ ...okReport, i3: { pass: false } }), 1);
  assert.equal(decideExitCode({ i1: { pass: true } }), 2);
  assert.equal(decideExitCode(null), 2);
});

test("配置解析：.dev.vars 与 wrangler.jsonc 键提取", () => {
  const vars = parseDevVars('# 注释\nCLOUDFLARE_API_TOKEN=abc123\nCLOUDFLARE_ACCOUNT_ID="acc-9"\nBADLINE\n');
  assert.equal(vars.CLOUDFLARE_API_TOKEN, "abc123");
  assert.equal(vars.CLOUDFLARE_ACCOUNT_ID, "acc-9");
  assert.equal("MISSING" in vars, false);
  const jsonc = `{\n // 注释\n "d1_databases": [{ "binding": "DB", "database_id": "3f392432-adad-40b5-8203-d2ee2c8e7c0b" }]\n}`;
  assert.equal(extractJsoncValue(jsonc, "database_id"), "3f392432-adad-40b5-8203-d2ee2c8e7c0b");
  assert.throws(() => extractJsoncValue("{}", "database_id"));
});

test("窗口构建：默认最近 1 个完整 UTC 日；--end 校验", () => {
  const nowMs = Date.parse("2026-11-15T04:17:00.000Z");
  assert.deepEqual(buildWindow(nowMs, 1), { from: "2026-11-14T00:00:00.000Z", to: "2026-11-15T00:00:00.000Z" });
  assert.deepEqual(buildWindow(nowMs, 2, "2026-11-10"), {
    from: "2026-11-08T00:00:00.000Z",
    to: "2026-11-10T00:00:00.000Z",
  });
  assert.throws(() => buildWindow(nowMs, 1, "2026-11-10T00:00:00Z"));
});
