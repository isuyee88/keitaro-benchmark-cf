import assert from "node:assert/strict";
import { test } from "node:test";

import { autoMergeStrategy, classifyChecks, gateFor, requiredReady } from "./delivery-gates.mjs";

const check = (name, conclusion) => ({ name, conclusion });

test("gateFor：CI 显示名映射到 canonical gate", () => {
  assert.equal(gateFor("lint + typecheck"), "quality");
  assert.equal(gateFor("ops release-gate self-tests"), "ops");
  assert.equal(gateFor("unit (vitest)"), "unit");
  assert.equal(gateFor("unit (qa receiver)"), "qa");
  assert.equal(gateFor("cloudflare-ops + bundle"), "cloudflare");
  assert.equal(gateFor("e2e (playwright, hermetic workerd+fixture)"), "e2e");
  assert.equal(gateFor("e2e-ui (playwright full matrix, shard 1/6)"), "e2e");
  assert.equal(gateFor("perf telemetry (302 P95 & Lighthouse, non-blocking)"), "perf");
  assert.equal(gateFor("security (gitleaks + npm audit, non-blocking)"), "security");
  assert.equal(gateFor("unknown"), null);
});

test("classifyChecks：quality 红必须被识别为阻塞", () => {
  const state = classifyChecks([
    check("lint + typecheck", "FAILURE"),
    check("unit (vitest)", "SUCCESS"),
    check("unit (qa receiver)", "SUCCESS"),
    check("ops release-gate self-tests", "SUCCESS"),
    check("cloudflare-ops + bundle", "SUCCESS"),
  ]);
  assert.equal(state.blockingFail.length, 1);
  assert.equal(state.blockingFail[0].gate, "quality");
});

test("classifyChecks：qa 红不误伤 unit；e2e 红非阻塞", () => {
  const state = classifyChecks([
    check("lint + typecheck", "SUCCESS"),
    check("unit (vitest)", "SUCCESS"),
    check("unit (qa receiver)", "FAILURE"),
    check("ops release-gate self-tests", "SUCCESS"),
    check("cloudflare-ops + bundle", "SUCCESS"),
    check("e2e (playwright, hermetic workerd+fixture)", "FAILURE"),
  ]);
  assert.deepEqual(
    state.blockingFail.map((row) => row.gate),
    ["qa"],
  );
  assert.deepEqual(
    state.nonBlockingFail.map((row) => row.gate),
    ["e2e"],
  );
});

test("requiredReady：缺 ops/qa 或仍在跑都不算 ready", () => {
  const base = [
    check("lint + typecheck", "SUCCESS"),
    check("unit (vitest)", "SUCCESS"),
    check("unit (qa receiver)", "SUCCESS"),
    check("ops release-gate self-tests", "SUCCESS"),
    check("cloudflare-ops + bundle", "SUCCESS"),
  ];
  assert.equal(requiredReady(base), true);
  assert.equal(requiredReady(base.filter((row) => !row.name.startsWith("ops"))), false);
  assert.equal(requiredReady([...base, check("unit (vitest)", "IN_PROGRESS")]), false);
  assert.equal(requiredReady([...base, check("quality", "FAILURE")]), false);
});

test("requiredReady：docs-only PR 的 SKIPPED / NEUTRAL 视为通过", () => {
  const docsOnly = [
    check("lint + typecheck", "SUCCESS"),
    check("unit (vitest)", "SKIPPED"),
    check("unit (qa receiver)", "SKIPPED"),
    check("ops release-gate self-tests", "SKIPPED"),
    check("cloudflare-ops + bundle", "SKIPPED"),
  ];
  assert.equal(requiredReady(docsOnly), true);
  assert.equal(requiredReady([...docsOnly, check("unit (vitest)", "FAILURE")]), false);
  assert.equal(
    requiredReady(docsOnly.map((row) => (row.name === "unit (vitest)" ? check(row.name, "NEUTRAL") : row))),
    true,
  );
});

test("requiredReady：独立异步 e2e-report（运行中/失败）不阻塞合并", () => {
  const base = [
    check("lint + typecheck", "SUCCESS"),
    check("unit (vitest)", "SUCCESS"),
    check("unit (qa receiver)", "SUCCESS"),
    check("ops release-gate self-tests", "SUCCESS"),
    check("cloudflare-ops + bundle", "SUCCESS"),
  ];
  // e2e 已迁至独立异步 workflow：无论 running 还是 failure，都不进入 requiredReady。
  assert.equal(requiredReady([...base, check("e2e (playwright, shard 1/4)", "IN_PROGRESS")]), true);
  assert.equal(requiredReady([...base, check("e2e report (non-blocking reference)", "SUCCESS")]), true);
  const failed = classifyChecks([...base, check("e2e (playwright, shard 2/4)", "FAILURE")]);
  assert.equal(failed.blockingFail.length, 0);
  assert.deepEqual(
    failed.nonBlockingFail.map((row) => row.gate),
    ["e2e"],
  );
  assert.equal(requiredReady([...base, check("e2e (playwright, shard 2/4)", "FAILURE")]), true);
});

test("autoMergeStrategy：未受保护的 main 不允许 arm auto-merge", () => {
  assert.equal(autoMergeStrategy({ protected: true, autoMergeRequested: true }), "arm-auto-merge");
  assert.equal(autoMergeStrategy({ protected: false, autoMergeRequested: true }), "wait-required-gates");
  assert.equal(autoMergeStrategy({ protected: true, autoMergeRequested: false }), "wait-required-gates");
  assert.equal(autoMergeStrategy({ protected: false, autoMergeRequested: false }), "wait-required-gates");
});
