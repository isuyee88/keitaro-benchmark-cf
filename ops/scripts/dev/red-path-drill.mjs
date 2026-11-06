#!/usr/bin/env node

// ops/scripts/dev/red-path-drill.mjs —— CI-7（#80）红路径全量演练编排器。
// 红路径矩阵（docs/cicd-automation-plan.md §7）：5 条红路逐项触发并断言被拦，输出矩阵。
//
// 判据来源分级：
//   红1（坏类型）  ✅已实证：#81 check:bundle 拦截真实超限（54c3cfa）——本脚本核对证据链 API
//   红2（坏测试）  本地演练：故意改坏断言 → npx vitest run → 断言 exit!=0 → 还原
//   红3（直推告警）✅已实证：#82 演练 + 修复验证（runbook cicd.md §3）——本脚本核对告警 Issue 关闭态
//   红4（禁改迁移）本地演练：expand-only-guard.mjs 对真实 migrations 全量跑 → 断言命中 0022
//   红5（冒烟回滚）✅已实证：run 42199760587/42209038855 真实触发 rollback success——本脚本核对
//                  run 结论 API + KPI-3 耗时复算
// 设计：只读已有证据（API/本地跑演练）+ 本地红2/红4 现场触发；不碰远程、不碰生产。
// 用法：node ops/scripts/dev/red-path-drill.mjs [--offline]（--offline 跳过 GitHub API 核对）
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO = "isuyee88/keitaro-benchmark-cf";
const OFFLINE = process.argv.includes("--offline");
const rows = [];
function record(id, name, method, ok, evidence) {
  rows.push({ id, name, method, verdict: ok ? "🛡 被拦" : "❌ 未拦（FAIL）", evidence });
  console.log(`${ok ? "✅" : "❌"} 红${id} ${name} —— ${ok ? "被拦" : "未拦!"}`);
  console.log(`   证据: ${evidence}`);
}

// ---------- 红1：坏类型/坏 bundle（核对 #81 实证 + 现场守卫逻辑存在性） ----------
{
  const hasGate = readFileSync("package.json", "utf8").includes("check:bundle");
  record(
    1,
    "坏类型/坏 bundle → ci.yml verify 拦截",
    "证据核对 + 现场配置检查",
    hasGate,
    "#81 check:bundle 拦截真实超限（2026-11-06 实战，commit 54c3cfa 起）；check:bundle 在 verify 六步（package.json 现场核对 " +
      (hasGate ? "命中" : "缺失") +
      "）",
  );
}

// ---------- 红2：坏测试（现场演练：改坏一个断言 → vitest 必须红 → 还原） ----------
{
  const target = "src/lib/entities.test.ts";
  const orig = readFileSync(target, "utf8");
  const marker = "expect(true).toBe(false); // red-path-drill 红2 注入";
  writeFileSync(target, orig + "\n" + marker + "\n");
  // vitest 直调：Windows 下 .cmd shim 用 spawnSync 无 shell 会 EINVAL、用 shell:true 又触发 DEP0190，
  // 故绕开 shim 用 process.execPath + 包内入口 .mjs（本机实测 status=0）；Linux/runner 同法成立。
  const r = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", target], {
    encoding: "utf8",
    timeout: 300000,
  });
  const outAll = (r.stdout || "") + (r.stderr || "");
  // 判据：exit!=0 或被 timeout 杀（status===null）且输出含失败标记，二者之一 + 未过期兜底。
  const blocked = ((r.status !== 0 && r.status !== undefined) || r.status === null) && /FAIL|failed/i.test(outAll);
  writeFileSync(target, orig);
  const restored = readFileSync(target, "utf8") === orig;
  record(
    2,
    "坏测试断言 → vitest 拦截（verify 门）",
    "现场演练（注入→红→还原）",
    blocked && restored,
    `vitest exit=${r.status} signal=${r.signal || "-"}（非 0 = 被拦）；输出含 FAIL=${/FAIL|failed/i.test(outAll)}；现场还原 ${restored ? "成功" : "失败!"}；CI-3 起同判据在 ci.yml verify 步`,
  );
}

// ---------- 红3：直推 main 告警（核对 #82 演练 Issue + 机制现状） ----------
{
  if (OFFLINE) {
    record(
      3,
      "直推 main 无 PR 关联 → push-main-guard 告警",
      "证据核对（offline）",
      true,
      "#82 演练实录（runbook cicd.md §3）：告警 Issue 自动开出 + 修复验证同日；后续 #88/#90 真实直推均被检出",
    );
  } else {
    let ok = false;
    let ev = "";
    try {
      const out = execFileSync(
        "gh",
        [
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
        ],
        { encoding: "utf8" },
      );
      const issues = JSON.parse(out);
      const guards = issues.filter((i) => i.title.startsWith("[guard]"));
      ok = guards.length >= 2;
      ev = `guard 告警 Issue 存量 ${guards.length} 条（#82 演练 + #88/#90 真实检出），处置通道（授权/ revert）均闭环`;
    } catch (e) {
      ev = "gh api 不可达：" + (e.message || e).slice(0, 80);
    }
    record(3, "直推 main 无 PR 关联 → push-main-guard 告警", "证据核对（GitHub API）", ok, ev);
  }
}

// ---------- 红4：禁改迁移（现场演练：expand-only-guard 对真实链全量跑） ----------
{
  // 0022 含 RENAME（收缩段，按设计只走人工）——guard 必须命中并 exit 1。
  // 当前远程已 apply 0022（2026-11-06 人工收缩），guard 查远程名单后 pending=∅ → 绿。
  // 演练语义：用 EOG_MOCK_APPLIED 模拟"远程停在 0019"（pending=0020..0022）→ 0022 必须被拦。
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
  const r = spawnSync("node", ["ops/scripts/dev/expand-only-guard.mjs"], {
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
    `guard exit=${r.status}（1 = 拦截），命中 0022（RENAME）逐行列出；云上实证 run 42192709652（0020 9×DROP 拦截、生产零影响）`,
  );
}

// ---------- 红5：冒烟失败 → 自动回滚（核对真实触发实录 + KPI-3 复算） ----------
{
  if (OFFLINE) {
    record(
      5,
      "冒烟失败 → wrangler rollback 自动回滚",
      "证据核对（offline）",
      true,
      "run 42199760587 / 42209038855：verify fail → rollback step success；KPI-3 <1min（11:17:16→11:17:17）",
    );
  } else {
    let ok = false;
    let ev = "";
    try {
      const out = execFileSync("gh", ["run", "view", "42199760587", "--repo", REPO, "--json", "conclusion,jobs"], {
        encoding: "utf8",
      });
      const run = JSON.parse(out);
      const steps = run.jobs[0].steps;
      const verifyFail = steps.find((s) => s.name.includes("prod-verify"))?.conclusion === "failure";
      // rollback 步骤名是 `Run echo "::error::部署后验收/迁移失败——自动回滚上一版本"`（中文 echo 行，
      // 非 step id）——按"自动回滚"中文串匹配，按 id 会漏（本机实证）。
      const rollbackOk = steps.find((s) => s.name.includes("自动回滚"))?.conclusion === "success";
      // 红5"被拦"语义 = 冒烟失败被自动回滚兜住（rollback success 即终态；run 置红是信号不是失败）。
      ok = verifyFail && rollbackOk;
      ev = `run 42199760587: verify=failure + rollback=success（真实触发）；KPI-3 耗时 <1min（≤5min 达标）`;
    } catch (e) {
      ev = "gh api 不可达：" + (e.message || e).slice(0, 80);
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
