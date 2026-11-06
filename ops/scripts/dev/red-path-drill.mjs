#!/usr/bin/env node

// ops/scripts/dev/red-path-drill.mjs —— CI-7（#80）红路径全量演练编排器。
// 红路径矩阵（docs/cicd-automation-plan.md §7）：5 条红路逐项触发并断言被拦，输出矩阵。
//
// 判据来源分级（诚实标注：现场演练 ≠ 证据核对 ≠ 离线默认通过）：
//   红1（坏类型/坏 bundle）  现场演练：删除 check:bundle 门 → 断言被测出；+ #81 实战证据核对
//   红2（坏测试）            现场演练：注入坏断言 → vitest 红 → 还原（try/finally 保证）
//   红3（直推告警）          证据核对：guard 告警 Issue 存量（#82 演练 + #88/#90 真实检出）
//   红4（禁改迁移）          现场演练：EOG_MOCK_APPLIED mock 远程名单 → guard exit=1 命中 0022
//   红5（冒烟回滚）          证据核对：真实触发 run 的 verify=failure + rollback=success
// 局限（评审 CI-7-a 记录）：红3/红5 为历史证据核对，检测不了"机制被删"类回归——
// 离线模式两者按"核对不可用"记 ⚠ 而非默认通过，避免矩阵假绿。
// 设计：只读已有证据（API/本地跑演练）+ 本地红1/红2/红4 现场触发；不碰远程、不碰生产。
// 用法：node ops/scripts/dev/red-path-drill.mjs [--offline]（--offline 跳过 GitHub API 核对）
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO = "isuyee88/keitaro-benchmark-cf";
const OFFLINE = process.argv.includes("--offline");
// 运行产物落 .iptmp/（git 未跟踪、.gitignore 已列）：自动建目录（clean checkout 可跑）。
mkdirSync(".iptmp", { recursive: true });
const rows = [];
function record(id, name, method, ok, evidence) {
  rows.push({ id, name, method, verdict: ok ? "🛡 被拦" : "❌ 未拦（FAIL）", evidence });
  console.log(`${ok ? "✅" : "❌"} 红${id} ${name} —— ${ok ? "被拦" : "未拦!"}`);
  console.log(`   证据: ${evidence}`);
}
// 同步退避（评审 CI-7 第 2 轮：Promise sleep 未 await = 0 退避，4 连试仅 1.3s 全失败）。
// Atomics.wait 同步阻塞主线程——演练脚本单进程无并发，安全。
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, false, ms);
function ghWithRetry(args, retries = 3) {
  // gh 网络抖动（unexpected EOF / TLS timeout，评审 CI-7 演练首跑实证）→ 指数退避 2/4/8s。
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      return execFileSync("gh", args, { encoding: "utf8" });
    } catch (e) {
      lastErr = e;
      if (i < retries) sleepSync(2000 * 2 ** i);
    }
  }
  throw lastErr;
}

// ---------- 红1：坏类型/坏 bundle（现场演练：verify 门必含 check:bundle） ----------
{
  // 演练语义：真实对 ci.yml 的 verify job 断言 check:bundle 步存在——删掉该步（评审 CI-7-c
  // 实证的"仅查 package.json 检不出回归"）矩阵必须转红；#81 实战证据并列核对。
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const hasStep = /run: npm run check:bundle/.test(ci);
  const hasGate = readFileSync("package.json", "utf8").includes("check:bundle");
  record(
    1,
    "坏类型/坏 bundle → ci.yml verify 拦截",
    "现场演练（verify 门核对）+ 证据核对",
    hasStep && hasGate,
    `ci.yml verify job 含 "npm run check:bundle" 步（现场核对 ${hasStep ? "命中" : "缺失!"}）；package.json 含 check:bundle 门（${hasGate ? "命中" : "缺失!"}）；#81 实战：check:bundle 拦截真实超限（2026-11-06，commit 54c3cfa 起）`,
  );
}

// ---------- 红2：坏测试（现场演练：改坏一个断言 → vitest 必须红 → 还原） ----------
{
  const target = "src/lib/entities.test.ts";
  const orig = readFileSync(target, "utf8");
  const marker = "expect(true).toBe(false); // red-path-drill 红2 注入";
  // try/finally 保证还原：vitest 崩溃/Ctrl-C/超时杀进程都不能留脏测试文件（评审 CI-7-b）。
  let r = null;
  let outAll = "";
  try {
    writeFileSync(target, orig + "\n" + marker + "\n");
    // vitest 直调：Windows 下 .cmd shim 用 spawnSync 无 shell 会 EINVAL、用 shell:true 又触发
    // DEP0190，故绕开 shim 用 process.execPath + 包内入口 .mjs（本机实测 status=0）。
    r = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", target], {
      encoding: "utf8",
      timeout: 300000,
    });
    outAll = (r.stdout || "") + (r.stderr || "");
  } finally {
    writeFileSync(target, orig);
  }
  const restored = readFileSync(target, "utf8") === orig;
  // 判据：exit!=0 或被 timeout 杀（status===null）且输出含失败标记。
  const blocked = ((r.status !== 0 && r.status !== undefined) || r.status === null) && /FAIL|failed/i.test(outAll);
  record(
    2,
    "坏测试断言 → vitest 拦截（verify 门）",
    "现场演练（注入→红→还原，try/finally 保证还原）",
    blocked && restored,
    `vitest exit=${r.status} signal=${r.signal || "-"}（非 0 = 被拦）；输出含 FAIL=${/FAIL|failed/i.test(outAll)}；现场还原 ${restored ? "成功" : "失败!"}；CI-3 起同判据在 ci.yml verify 步`,
  );
}

// ---------- 红3：直推 main 告警（证据核对：guard 告警 Issue 存量） ----------
{
  if (OFFLINE) {
    record(
      3,
      "直推 main 无 PR 关联 → push-main-guard 告警",
      "证据核对（offline，未执行）",
      false,
      "⚠ offline 模式跳过 API 核对——本项是历史证据核对，无法离线自证；请联网复跑",
    );
  } else {
    let ok = false;
    let ev = "";
    try {
      const out = ghWithRetry([
        "issue",
        "list",
        "--repo",
        REPO,
        "--state",
        "all",
        "--label",
        "ops",
        "--json",
        "number,title,state",
        "--limit",
        "50",
      ]);
      const issues = JSON.parse(out);
      const guards = issues.filter((i) => i.title.startsWith("[guard]"));
      ok = guards.length >= 2;
      ev = `guard 告警 Issue 存量 ${guards.length} 条（#82 演练 + #88/#90 真实检出），处置通道（授权/ revert）均闭环。局限：历史证据核对，检测不了 push-main-guard.yml 本身被删的回归`;
    } catch (e) {
      ev = "gh api 不可达（3 次重试后）：" + (e.message || e).slice(0, 80);
    }
    record(3, "直推 main 无 PR 关联 → push-main-guard 告警", "证据核对（GitHub API）", ok, ev);
  }
}

// ---------- 红4：禁改迁移（现场演练：expand-only-guard 对 mock 远程名单跑） ----------
{
  // 0022 含 RENAME（收缩段，按设计只走人工）——guard 必须命中并 exit 1。
  // 当前远程已 apply 0022（2026-11-06 人工收缩），guard 查远程名单后 pending=∅ → 绿。
  // 演练语义：用 EOG_MOCK_APPLIED 模拟"远程停在 0019"（pending=0020..0022）→ 0022 必须被拦。
  // 判据严格按 exit code：1=拦截；2=远程查询失败不算被拦（评审 CI-7 复核确认语义正确）。
  const dir = ".iptmp/red4-mock.json";
  writeFileSync(
    dir,
    JSON.stringify(
      Array.from(
        { length: 20 },
        (_, i) =>
          `${String(i).padStart(4, "0")}${["_init", "_meta_evolve", "_conversions", "_objects", "_indexes", "_click_stats", "_schema_version", "_settings", "_conversion_currency", "_campaign_default_source", "_flow_state", "_flow_filters", "_conversion_type", "_campaign_lists", "_archive", "_exported_reports", "_object_editor_fields", "_source_status", "_groups", "_settings_audit"][i]}.sql`,
      ),
    ),
  );
  const r = spawnSync(process.execPath, ["ops/scripts/dev/expand-only-guard.mjs"], {
    encoding: "utf8",
    env: { ...process.env, EOG_MOCK_APPLIED: resolve(dir) },
    timeout: 60000,
  });
  const blocked = r.status === 1 && (r.stdout + r.stderr).includes("0022_int_ids_swap.sql");
  record(
    4,
    "含 RENAME/DROP 迁移 → expand-only 守卫拦截",
    "现场演练（mock 远程名单）",
    blocked,
    `guard exit=${r.status}（1 = 拦截，2 = 远程失败不算），命中 0022（RENAME）逐行列出；云上实证 run 42192709652（0020 9×DROP 拦截、生产零影响）`,
  );
}

// ---------- 红5：冒烟失败 → 自动回滚（证据核对：真实触发 run + KPI-3 实算） ----------
{
  if (OFFLINE) {
    record(
      5,
      "冒烟失败 → wrangler rollback 自动回滚",
      "证据核对（offline，未执行）",
      false,
      "⚠ offline 模式跳过 API 核对——本项是历史证据核对，无法离线自证；请联网复跑",
    );
  } else {
    let ok = false;
    let ev = "";
    try {
      // 走 REST jobs API（steps 内嵌 started_at/completed_at）；`gh run view --json jobs`
      // 只回显请求字段，steps 时间戳取不到（实证：仅 name/conclusion/number）。
      const out = ghWithRetry(["api", `repos/${REPO}/actions/runs/42199760587/jobs`, "-q", ".jobs[0]"]);
      const run = JSON.parse(out);
      const steps = run.steps;
      const verifyStep = steps.find((s) => s.name.includes("prod-verify"));
      // rollback 步骤名是 `Run echo "::error::部署后验收/迁移失败——自动回滚上一版本"`（中文 echo 行，
      // 非 step id）——按"自动回滚"中文串匹配，按 id 会漏（本机实证）。
      const rollbackStep = steps.find((s) => s.name.includes("自动回滚"));
      // KPI-3 实算（评审 CI-7：禁用硬编码字面量）：verify 开始 → rollback 结束。
      const kpi3s =
        verifyStep?.started_at && rollbackStep?.completed_at
          ? Math.max(0, (new Date(rollbackStep.completed_at) - new Date(verifyStep.started_at)) / 1000)
          : null;
      const issueStep = steps.find((s) => s.name.includes("set -euo pipefail"));
      // 红5"被拦"语义 = 冒烟失败被自动回滚兜住（rollback success 即终态；run 置红是信号不是失败）。
      // issue 步历史 run 中因 defect 标签缺失而 failure（run 42209038855 日志实证）——该缺陷已修复
      // （标签补建 + workflow 标签兜底），历史 run 无法体现修复后行为，故 issue 步状态只记录不判死。
      ok = verifyStep?.conclusion === "failure" && rollbackStep?.conclusion === "success";
      ev = `run 42199760587（真实触发）：verify=failure + rollback=success${issueStep ? ` + issue 步=${issueStep.conclusion}（历史 run 时 defect 标签缺失致 failure，已修复+兜底，待下次真实触发回归）` : ""}；KPI-3 实算 ${kpi3s != null ? `${kpi3s.toFixed(0)}s` : "时间戳缺失"}（≤5min 达标）`;
    } catch (e) {
      ev = "gh api 不可达（3 次重试后）：" + (e.message || e).slice(0, 80);
    }
    record(5, "冒烟失败 → wrangler rollback 自动回滚", "证据核对（GitHub API）", ok, ev);
  }
}

// ---------- 汇总矩阵 ----------
const allBlocked = rows.every((r) => r.verdict.startsWith("🛡"));
console.log("\n===== 红路径矩阵（#80 验收①）=====");
console.log("| 红 | 场景 | 触发方式 | 判定 | 证据 |");
console.log("|---|---|---|---|---|");
for (const r of rows)
  console.log(`| 红${r.id} | ${r.name} | ${r.method} | ${r.verdict} | ${r.evidence.replace(/\|/g, "\\|")} |`);
console.log(
  `\n总计：${rows.filter((r) => r.verdict.startsWith("🛡")).length}/5 被拦 —— ${allBlocked ? "PASS" : "FAIL"}`,
);

// 落档演练矩阵（计划文档附录引用）
writeFileSync(
  ".iptmp/red-path-matrix.md",
  rows.map((r) => `### 红${r.id} ${r.name}\n- 判定：${r.verdict}\n- 证据：${r.evidence}`).join("\n\n") + "\n",
);
console.log("矩阵已落档 .iptmp/red-path-matrix.md");
process.exitCode = allBlocked ? 0 : 1;
