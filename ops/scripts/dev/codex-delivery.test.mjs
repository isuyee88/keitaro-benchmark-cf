import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const invoke = (args, input = "") =>
  spawnSync(process.execPath, ["ops/run.mjs", ...args], {
    cwd: root,
    encoding: "utf8",
    input,
    // #450：preflight 一次并行跑 40+ 测试文件，spawn 在负载下会超 10s 被杀（status=null 假红）。
    timeout: 30000,
    shell: false,
    windowsHide: true,
  });
test("deploy without an environment stops before invoking Wrangler or build", () => {
  const r = invoke(["deploy"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /deploy 需指定环境/);
  assert.doesNotMatch(r.stdout, /> wrangler|> npm run build/);
});
test("unknown deploy environment is rejected before any platform call", () => {
  const r = invoke(["deploy", "unexpected"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /deploy 环境须为/);
  assert.doesNotMatch(r.stdout, /> wrangler|> npm run build/);
});
test("production confirmation refusal stops before build and Wrangler", () => {
  const r = invoke(["deploy", "prod"], "no\n");
  assert.equal(r.status, 3);
  assert.match(r.stderr, /未确认/);
  assert.doesNotMatch(r.stdout, /> wrangler|> npm run build/);
});

test("unsupported deploy flags cannot bypass evidence or platform guards", () => {
  const r = invoke(["deploy", "prod", "--skip-checks"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /does not support --skip-checks/);
  assert.doesNotMatch(r.stdout, /> wrangler|> npm run build/);
});
