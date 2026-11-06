#!/usr/bin/env node
// preflight-push.mjs —— 推送前关卡（CI 镜像，2026-11-07）。
// 背景（ops/runbook/cicd.md §6 五类归因）：高频拉扯 = ① UI 变更未同步 e2e 断言（#99 首跑
// preview-e2e 红）② 迁移守卫/漂移（0023 分支落后、0024 守卫转人工）③ bundle 预算（#81 越界）。
// 本脚本按未推送变更文件选择 CI 同款检查，把 ①②③ 挡在 push 之前；直推 main 红痕预警常驻。
// husky pre-push 调用；授权跳过 = git push --no-verify（AGENTS.md「推送前关卡」节）。
// 用法：node ops/scripts/dev/preflight-push.mjs [--full]
//   默认按变更文件选择；--full 跑全部检查（交付前自证用）。
// 退出码：0 全绿；1 检查失败；2 环境不可用（远程 D1 不可达——先挂代理重试，勿当作检查红）。
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const FULL = process.argv.includes("--full");
const t0 = Date.now();
const SH = process.platform === "win32"; // npm/npx 是 .cmd shim，须 shell 解释（guard 同型惯例）

// —— 变更集：upstream 优先，缺省 origin/main（PR 分支与 main 直推通用）——
function gitOut(args) {
  const r = spawnSync("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
  return r.stdout;
}
const up = spawnSync("git", ["rev-parse", "--verify", "--quiet", "@{u}"], { encoding: "utf8" });
const base = up.status === 0 && up.stdout.trim() ? "@{u}" : "origin/main";
const files = gitOut(["diff", "--name-only", `${base}...HEAD`])
  .split("\n")
  .map((s) => s.trim())
  .filter(Boolean);
const hit = (re) => files.some((f) => re.test(f));

// —— ⓪ 直推红痕预警（常驻不阻断；push-main-guard 仍按设计置红 + 开告警 Issue，cicd.md §3）——
try {
  const branch = gitOut(["branch", "--show-current"]).trim();
  if (branch === "main" && gitOut(["rev-list", "--count", "origin/main..HEAD"]).trim() !== "0") {
    console.log(
      "[preflight] ⚠️ 直推 main：将触发 push-main-guard 置红 + 开告警 Issue（cicd.md §3）；授权直推须在告警 Issue 评论授权语境后关闭。",
    );
  }
} catch {
  /* git 状态读不出来就跳过预警，不挡推送 */
}

// —— 检查项选择：按变更文件命中历史失败类 ——
const checks = [];
const node = process.execPath;
if (FULL || hit(/^migrations\//)) {
  checks.push(
    {
      name: "expand-only-guard",
      why: "0020/0024 型 RENAME/DROP 拦截（转人工前先本地确认）",
      run: [node, ["ops/scripts/dev/expand-only-guard.mjs"]],
      envFail: false,
    },
    {
      name: "d1-drift-check",
      why: "0023 型：分支落后 main 的迁移漂移",
      run: [node, ["ops/scripts/dev/d1-drift-check.mjs"]],
      envFail: true,
    },
  );
}
if (FULL || hit(/^src\/|^web\/|^shared\/|^package\.json$|^vite\.config\.|^wrangler\.jsonc$/)) {
  checks.push(
    { name: "build", why: "先 build 产出 dist（vite preview 依赖）", run: ["npm", ["run", "build"]], envFail: false },
    { name: "check:bundle", why: "#81 型：bundle 预算越界", run: ["npm", ["run", "check:bundle"]], envFail: false },
  );
}
if (FULL || hit(/^e2e\/|^web\/src\//)) {
  // CI 同款排除 prod-review（依赖未跟踪的本地产物，无法进 CI）
  const specs = readdirSync("e2e")
    .filter((f) => f.endsWith(".spec.ts") && !f.includes("prod-review"))
    .map((f) => `e2e/${f}`);
  checks.push({
    name: "preview-e2e(local)",
    why: "#99 型：UI 改列忘同步 e2e 断言（本地跑需外网代理：AE 绑定访问远端）",
    run: ["npx", ["playwright", "test", ...specs]],
    envFail: false,
    // wrangler 检测到代理变量会把 localhost 健康检查也走代理 → webServer 90s 超时；
    // 回环必须豁免（2026-11-07 三跑实证）。env 在 spawn 时统一注入。
    loopbackBypass: true,
  });
}

// 回环豁免：代理变量存在但 NO_PROXY 未含 localhost 时强制补上（幂等）。
// 否则 wrangler 把 localhost 健康检查也走代理 → webServer 90s 超时（2026-11-07 实证）。
function childEnv() {
  const out = { ...process.env };
  const LOOPBACK = "localhost,127.0.0.1,::1";
  for (const key of ["NO_PROXY", "no_proxy"]) {
    const cur = out[key];
    if (!cur) {
      if (out.HTTPS_PROXY || out.https_proxy || out.HTTP_PROXY || out.http_proxy) out[key] = LOOPBACK;
      continue;
    }
    const parts = cur
      .split(",")
      .concat(LOOPBACK.split(","))
      .filter((v, i, a) => v && a.indexOf(v) === i);
    out[key] = parts.join(",");
  }
  return out;
}

if (checks.length === 0) {
  console.log(`[preflight] 变更 ${files.length} 文件未命中任何检查类（docs/ops/杂项），放行。`);
  process.exit(0);
}

console.log(`[preflight] 变更集 ${files.length} 文件（vs ${base}）→ ${checks.length} 项检查：`);
for (const c of checks) console.log(`  - ${c.name}（${c.why}）`);

let failed = 0;
let envFail = false;
for (const c of checks) {
  const [cmd, args] = c.run;
  const ct0 = Date.now();
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    shell: SH,
    stdio: ["ignore", "pipe", "pipe"],
    env: c.loopbackBypass ? childEnv() : process.env,
  });
  const secs = ((Date.now() - ct0) / 1000).toFixed(0);
  if (r.status !== 0) {
    failed++;
    envFail = c.envFail && r.status === 2;
    console.log(
      `\n[preflight] ❌ ${c.name}（exit ${r.status}，${secs}s）——${envFail ? "环境不可用（远程 D1 不可达），挂代理重试；非检查红" : `历史失败类：${c.why}`}`,
    );
    if (r.stdout) console.log(r.stdout.split("\n").slice(-40).join("\n"));
    if (r.stderr) console.log(r.stderr.split("\n").slice(-10).join("\n"));
    break; // 快速失败：第一处红即停，不烧完剩余检查
  }
  console.log(`[preflight] ✅ ${c.name}（${secs}s）`);
}

const total = ((Date.now() - t0) / 1000).toFixed(0);
if (failed > 0) {
  console.log(
    envFail
      ? `\n[preflight] 环境不可用（exit 2）——网络恢复后重跑，或授权走 git push --no-verify。总耗时 ${total}s`
      : `\n[preflight] FAIL —— 修复后再推，或授权走 git push --no-verify（须留授权语境）。总耗时 ${total}s`,
  );
  process.exit(envFail ? 2 : 1);
}
console.log(`\n[preflight] 全绿（${checks.length} 项，总耗时 ${total}s）——可推送。`);
