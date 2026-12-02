// provider-route-probe.test.mjs —— #605 T3 provider 路由实测校验器（hermetic，无网络、无子进程）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseArgs,
  validProbe,
  evaluateProbe,
  executedMatches,
  buildSnapshot,
  resultPayload,
} from "./provider-route-probe.mjs";

function probe(overrides = {}) {
  return {
    schemaVersion: 1,
    observedAt: "2026-11-30T00:00:00.000Z",
    provider: "taotokennet",
    requestedModel: "deepseek-v4.1-flash-1017",
    executedModel: "zai-org/GLM-5.3-Flash",
    runId: "run-probe-0001",
    taskId: "task-probe-0001",
    status: "completed",
    source: "t3.task_status",
    ...overrides,
  };
}

function snapshotFor(requested = "deepseek-v4.1-flash-1017", accepted = ["zai-org/GLM-5.3-Flash"]) {
  return { schemaVersion: 1, requestedModel: requested, acceptedExecutedModels: accepted };
}

test("真实 probe + 匹配快照 → verified / exit 0", () => {
  const outcome = evaluateProbe(probe(), snapshotFor());
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.outcome, "verified");
});

test("executedModel 为空/缺失 → unknown / exit 1，停止交接", () => {
  const outcome = evaluateProbe(probe({ executedModel: "" }), undefined);
  assert.equal(outcome.exitCode, 1);
  assert.equal(outcome.outcome, "unknown");
});

test("只记录（无快照）→ recorded / exit 0，注明证明边界", () => {
  const outcome = evaluateProbe(probe(), undefined);
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.outcome, "recorded");
  assert.match(outcome.reason, /供应商自报元数据/);
});

test("型号不一致（快照要求不同 executed）→ mismatch / exit 1，不静默降级", () => {
  const outcome = evaluateProbe(probe({ executedModel: "some-other/model" }), snapshotFor());
  assert.equal(outcome.exitCode, 1);
  assert.equal(outcome.outcome, "mismatch");
});

test("快照允许后缀匹配（如 *:suffix 表示独立实现标记不可代替实测）", () => {
  const outcome = evaluateProbe(
    probe({ executedModel: "zai-org/GLM-5.3-Flash" }),
    snapshotFor("deepseek-v4.1-flash-1017", ["*:Flash"]),
  );
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.outcome, "verified");
});

test("status 非 completed → not-completed / exit 1", () => {
  const outcome = evaluateProbe(probe({ status: "running" }), undefined);
  assert.equal(outcome.exitCode, 1);
  assert.equal(outcome.outcome, "not-completed");
});

test("缺 runId/taskId → invalid / exit 1", () => {
  assert.equal(evaluateProbe(probe({ runId: "" }), undefined).exitCode, 1);
  assert.equal(evaluateProbe(probe({ taskId: "" }), undefined).exitCode, 1);
});

test("缺 --probe → 参数错误 exit 2", () => {
  assert.throws(
    () => parseArgs(["validate"]),
    (error) => error.exitCode === 2,
  );
  assert.throws(
    () => parseArgs(["snapshot", "--probe", "x"]),
    (error) => error.exitCode === 2,
  );
});

test("--expect 与 probe 请求模型不一致 → mismatch / exit 1", () => {
  const outcome = evaluateProbe(probe({ requestedModel: "other-model" }), snapshotFor());
  assert.equal(outcome.exitCode, 1);
  assert.equal(outcome.outcome, "mismatch");
});

test("snapshot 只接受含 executedModel 的 probe，写入映射快照", () => {
  const built = buildSnapshot(probe());
  assert.deepEqual(built.acceptedExecutedModels, ["zai-org/GLM-5.3-Flash"]);
  assert.equal(built.requestedModel, "deepseek-v4.1-flash-1017");
  assert.throws(() => buildSnapshot(probe({ executedModel: "" })));
});

test("resultPayload 不泄露额外字段，保留 run/task ID", () => {
  const payload = resultPayload(probe(), { outcome: "verified", reason: "x", exitCode: 0 });
  assert.equal(payload.probe.runId, "run-probe-0001");
  assert.equal(payload.probe.taskId, "task-probe-0001");
  assert.equal(payload.probe.executedModel, "zai-org/GLM-5.3-Flash");
  assert.equal(payload.probe.threadId, null);
});

test("validProbe 拒绝缺 source / 非 ISO observedAt", () => {
  assert.equal(validProbe(probe({ source: "" })), false);
  assert.equal(validProbe(probe({ observedAt: "not-a-date" })), false);
  assert.equal(validProbe(probe()), true);
});

test("executedMatches 空快照恒 false", () => {
  assert.equal(executedMatches("zai-org/GLM-5.3-Flash", { acceptedExecutedModels: [] }), false);
  assert.equal(executedMatches("zai-org/GLM-5.3-Flash", undefined), false);
});
