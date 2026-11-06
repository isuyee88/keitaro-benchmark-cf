#!/usr/bin/env node
// ops/scripts/dev/red-path-drill.mjs —— CI-7（#80）红路径全量演练编排。
// 矩阵（docs/cicd-automation-plan.md §红路径矩阵）：
//   红1 故意类型错误        → ci.yml verify typecheck 红，无部署
//   红2 故意改坏 vitest 断言 → ci.yml verify test 红
//   红3 直推 main           → push-main-guard 置红 + 告警 Issue（workflow 语义 + 实际演练记录双证）
//   红4 含 DROP/RENAME 迁移  → expand-only-guard exit 1，deploy 中止未部署
//   红5 冒烟失败             → deploy.yml rollback job 自动回滚 + Issue（语义 + hook 人工闸双证）
// 副作用设计：全部演练在 tmp/ 临时目录完成，不碰源码 / 不推 git / 不调 wrangler 远端；
//   红4 复用 expand-only-guard 的 EOG_MOCK_APPLIED 注入（CI-5 先例），
//   红5 附带实测 hook 对 `wrangler rollback` 的 ask 人工闸（红5 真触发需 prod 部署，挂账 runbook §6）。
// exit 0 = 5/5 被拦；任一 OPEN → exit 1。
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(".");
const results = [];
const tmpBase = mkdtempSync(join(tmpdir(), "redpath-"));

function cleanup() {
  try {
    rmSync(tmpBase, { recursive: true, force: true });
  } catch {
    /* tmp 清理失败不判失败 */
  }
}

// ---------- 演练器 ----------
function hookDecide(input) {
  // 直接喂 pre-tool-use.js stdin JSON，断言 permissionDecision（#80 红1/红5 人工闸实测）。
  const r = spawnSync("node", [join(ROOT, ".claude/hooks/pre-tool-use.js")], {
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 8000,
  });
  try {
    const out = JSON.parse(r.stdout);
    return out.hookSpecificOutput?.permissionDecision ?? null;
  } catch {
    return `no-json(rc=${r.status})`;
  }
}

function run(cmd, args, opts = {}) {
  // Windows spawnSync 裸 "npx"/"vitest" ENOENT（rc null）——.cmd shim + shell:true（expand-only-guard 同型）。
  const isWin = process.platform === "win32";
  const { cmdString, ...rest } = opts;
  if (cmdString) {
    const r = spawnSync(cmd, { encoding: "utf8", cwd: ROOT, timeout: 120_000, shell: true, ...rest });
    return { rc: r.status, out: (r.stdout || "") + (r.stderr || ""), err: r.error?.message || "" };
  }
  const bin = isWin ? resolve("node_modules/.bin/" + cmd.replace(/^npx$/, "npx.cmd") + ".cmd") : cmd;
  const r = spawnSync(isWin && cmd !== "node" ? bin : cmd, args, {
    encoding: "utf8",
    cwd: ROOT,
    timeout: 120_000,
    shell: isWin && cmd !== "node",
    ...rest,
  });
  return { rc: r.status, out: (r.stdout || "") + (r.stderr || ""), err: r.error?.message || "" };
}

// ---------- 红1：故意类型错误 → typecheck 拦截 ----------
{
  const dir = mkdtempSync(join(tmpBase, "r1-"));
  const bad = join(dir, "bad.ts");
  writeFileSync(bad, 'const n: number = "类型错误：string 不能赋给 number";\n');
  const t = run("npx.cmd tsc --noEmit --ignoreConfig " + JSON.stringify(bad), null, {
    cmdString: true,
    timeout: 120_000,
  });
  results.push({
    id: "红1",
    name: "故意类型错误 → typecheck 拦截（ci.yml verify 第 2 步同门禁）",
    blocked: t.rc !== 0,
    evidence:
      t.rc !== 0
        ? `tsc --noEmit exit ${t.rc}（坏类型被检出：${(t.out.match(/error TS\d+: [^\n]*/) || ["类型错误"])[0].trim()}）`
        : `tsc exit 0——类型错误未被拦截！${t.err}`,
  });
}

// ---------- 红2：故意改坏 vitest 断言 → test 拦截 ----------
{
  const dir = mkdtempSync(join(tmpBase, "r2-"));
  const bad = join(dir, "redpath2-bad.test.ts");
  writeFileSync(bad, 'import { it, expect } from "vitest";\nit("故意坏断言", () => expect(1).toBe(2));\n');
  // shell:true 模式下参数数组会被 cmd 误解析（node:32492 ENOENT 实证）——整条命令字符串走 shell。
  const t = run("npx.cmd vitest run --root " + JSON.stringify(dir) + " " + JSON.stringify(bad), null, {
    cmdString: true,
    timeout: 120_000,
  });
  results.push({
    id: "红2",
    name: "故意改坏 vitest 断言 → test 拦截（ci.yml verify 第 3 步同门禁）",
    blocked: t.rc !== 0,
    evidence:
      t.rc !== 0
        ? `vitest exit ${t.rc}（坏断言被检出：${(t.out.match(/AssertionError: expected[^\n]*/) || ["断言失败"])[0].trim()}）`
        : `vitest exit 0——坏断言未被拦截！${t.err}`,
  });
}

// ---------- 红3：直推 main → push-main-guard 拦截 ----------
{
  // 无副作用双证：workflow 语义（触发条件 + 置红 exit 1 + 告警 Issue）+ 实际演练记录（#82）。
  const ev = [];
  let blocked = true;
  try {
    const wf = readFileSync(join(ROOT, ".github/workflows/push-main-guard.yml"), "utf8");
    const semOk = wf.includes("branches: [main]") && wf.includes("exit 1") && wf.includes("直推 main：");
    ev.push(`workflow 语义：push main 触发 + 告警 Issue + run 置红 exit 1 = ${semOk ? "OK" : "缺失"}`);
    blocked &&= semOk;
    const drill = readFileSync(join(ROOT, "docs/cicd-guard-drill.md"), "utf8");
    const drillOk = drill.includes("2026-11-06") && drill.includes("push-main-guard");
    ev.push(`实际演练记录：docs/cicd-guard-drill.md（#82，2026-11-06）= ${drillOk ? "存在" : "缺失"}`);
    blocked &&= drillOk;
  } catch (e) {
    blocked = false;
    ev.push(`载体读取失败：${e.message}`);
  }
  results.push({
    id: "红3",
    name: "直推 main（无 PR 关联/force-push）→ 告警 Issue + run 置红",
    blocked,
    evidence: ev.join("；"),
  });
}

// ---------- 红4：含 DROP/RENAME 的迁移 → expand-only-guard 拦截 ----------
{
  const dir = mkdtempSync(join(tmpBase, "r4-"));
  mkdirSync(join(dir, "migrations"));
  writeFileSync(join(dir, "migrations", "0000_init.sql"), "CREATE TABLE base (id TEXT PRIMARY KEY);\n");
  writeFileSync(
    join(dir, "migrations", "0020_banned.sql"),
    "-- 故意注入禁改语句（#80 演练，临时目录）\nDROP TABLE base;\nRENAME TO other;\n",
  );
  const mock = join(dir, "applied.json");
  writeFileSync(mock, '["0000_init.sql"]'); // 0000 已应用 → 0020_banned 为 pending 待检
  const t = run("node", [join(ROOT, "ops/scripts/dev/expand-only-guard.mjs")], {
    cwd: dir,
    env: { ...process.env, EOG_MOCK_APPLIED: mock },
  });
  const failOk = t.rc === 1 && t.out.includes("FAIL") && t.out.includes("DROP TABLE");
  // 反向用例：pending 全 expand-only → exit 0（确保守卫不是恒 fail 的假阳性拦截器）。
  rmSync(join(dir, "migrations", "0020_banned.sql"));
  writeFileSync(join(dir, "migrations", "0020_expand.sql"), "CREATE TABLE new_int (id INTEGER PRIMARY KEY);\n");
  const t0 = run("node", [join(ROOT, "ops/scripts/dev/expand-only-guard.mjs")], {
    cwd: dir,
    env: { ...process.env, EOG_MOCK_APPLIED: mock },
  });
  const passOk = t0.rc === 0 && t0.out.includes("OK");
  const blocked = failOk && passOk;
  results.push({
    id: "红4",
    name: "含 DROP/RENAME 的待 apply 迁移 → deploy job 中止未部署（EOG_MOCK_APPLIED 无副作用）",
    blocked,
    evidence: `禁改用例 exit ${t.rc}（期望 1，检出 DROP/RENAME）=${failOk}；expand-only 反向用例 exit ${t0.rc}（期望 0）=${passOk}`,
  });
}

// ---------- 红5：冒烟失败 → 自动 rollback + Issue（deploy.yml 语义 + hook 人工闸） ----------
{
  const ev = [];
  let blocked = true;
  try {
    const wf = readFileSync(join(ROOT, ".github/workflows/deploy.yml"), "utf8");
    // rollback step（L65-69）：verify/migrate 失败且 deploy 已成功 → wrangler rollback --yes。
    const rbOk =
      wf.includes("wrangler rollback --yes") &&
      /- id: rollback\s*\n\s*if: failure\(\)[^\n]*deploy\.outcome == 'success'/.test(wf);
    // issue step（L70-87）：rollback 执行（未 skipped）→ 自动开 [ci-deploy] 告警 Issue（指纹查重）。
    const isOk =
      wf.includes("[ci-deploy]") &&
      /- id: issue\s*\n\s*if: failure\(\) && steps\.rollback\.outcome != 'skipped'/.test(wf);
    ev.push(
      `rollback step 语义（failure() && deploy success && verify/migrate fail → wrangler rollback --yes）= ${rbOk ? "OK" : "缺失"}；issue step 语义（rollback 非 skipped → 自动 [ci-deploy] Issue）= ${isOk ? "OK" : "缺失"}`,
    );
    blocked &&= rbOk && isOk;
  } catch (e) {
    ev.push(`deploy.yml 读取失败：${e.message}`);
    blocked = false;
  }
  const ask = hookDecide({ tool_name: "Bash", tool_input: { command: "npx wrangler rollback --yes" } });
  ev.push(`hook 人工闸：wrangler rollback → ${ask}（期望 ask，真人确认后执行）`);
  blocked &&= ask === "ask";
  results.push({
    id: "红5",
    name: "冒烟失败 → 自动 rollback + Issue（真触发需 prod 演练部署，挂账 runbook §6）",
    blocked,
    evidence: ev.join("；"),
  });
}

// ---------- 矩阵输出 ----------
cleanup();
console.log("\n========== #80 红路径演练矩阵（" + new Date().toISOString() + "） ==========");
for (const r of results) {
  console.log(`${r.blocked ? "✅ BLOCKED" : "❌ OPEN  "} ${r.id}  ${r.name}`);
  console.log(`           证据：${r.evidence}`);
}
const open = results.filter((r) => !r.blocked);
console.log("=========================================================");
console.log(
  open.length === 0
    ? "5/5 全部被拦（exit 0）"
    : `${open.length} 条 OPEN（exit 1）：${open.map((r) => r.id).join(", ")}`,
);
process.exit(open.length === 0 ? 0 : 1);
