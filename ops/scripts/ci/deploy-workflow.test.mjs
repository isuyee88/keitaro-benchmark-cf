import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const deployWorkflow = readFileSync(new URL("../../../.github/workflows/deploy.yml", import.meta.url), "utf8");

const catchUpStep = deployWorkflow.slice(
  deployWorkflow.indexOf("Catch up when superseded"),
  deployWorkflow.indexOf("Verify credentials present"),
);

test("superseded catch-up excludes the current deploy run itself (run 50047344321 self-match regression)", () => {
  // workflow_run 触发的 deploy run 记录的 head_sha 是触发时刻 main 顶端，可能等于 remote_main；
  // 不排除自身会把当前 run 误算为「已部署/在途」而跳过 catch-up（run 50047344321 实测）。
  assert.match(catchUpStep, /\.id != \(\$\{\{ github\.run_id \}\} \| tonumber\)/);
  assert.match(catchUpStep, /\.head_sha == \\"\$remote_main\\"/);
});

test("superseded catch-up treats every non-completed run status as in-flight", () => {
  for (const status of ["in_progress", "queued", "waiting", "requested", "pending"]) {
    assert.match(
      catchUpStep,
      new RegExp(`\\.status == \\\\"${status}\\\\"`),
      `in-flight status ${status} must be counted`,
    );
  }
  assert.match(catchUpStep, /\.conclusion == \\"success\\"/);
});

test("superseded catch-up still dispatches deploy of latest main and never bypasses release invariants", () => {
  assert.match(
    catchUpStep,
    /gh api -X POST "repos\/\$\{\{ github\.repository \}\}\/actions\/workflows\/deploy\.yml\/dispatches"/,
  );
  assert.match(catchUpStep, /-f ref=main/);
  // 发布器、健康核验与阻塞门禁均保留原样：catch-up 只负责补发最新 main 的常规 deploy run。
  const deployStep = deployWorkflow.slice(
    deployWorkflow.indexOf("Deploy via ops/run.mjs"),
    deployWorkflow.indexOf("Post-deploy health check"),
  );
  assert.match(deployStep, /node ops\/run\.mjs deploy prod --yes --bypass/);
  assert.match(deployWorkflow, /Post-deploy health check/);
  assert.match(deployWorkflow, /false-success detection/);
  // 不得用 --admin/--force 或跳过 gate 的方式放行。
  assert.doesNotMatch(deployWorkflow, /--admin/);
});
