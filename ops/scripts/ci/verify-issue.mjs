#!/usr/bin/env node
// verify-issue.mjs —— #151 per-issue 自动化验证 runner。
// 清单见 issue-checks.mjs（issue# → checks[]）；本脚本按 Issue 号执行其验收命令并汇总。
// 设计约束（#151 方案）：清单驱动单 runner——新增 Issue = 清单加 entry，不新增脚本文件；
// 报告可直接作 Issue 证据评论（--markdown，§14 关闭带证据）。
//
// 用法：
//   node ops/scripts/ci/verify-issue.mjs <issue> [--e2e] [--markdown]
//   node ops/scripts/ci/verify-issue.mjs --all [--e2e] [--markdown]
//   node ops/scripts/ci/verify-issue.mjs --list
// 退出码：0 全绿；1 有失败/未登记；2 用法错误。
// --e2e：包含 kind="e2e" 检查（需本地 build 先行；CI 由 workflow e2e job 负责）。
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ISSUE_CHECKS, ISSUE_CHECKS_ORDER } from "./issue-checks.mjs";

const CHECK_TIMEOUT_MS = 5 * 60_000;

function usage() {
  console.log(`用法：node ops/scripts/ci/verify-issue.mjs <issue> [--e2e] [--markdown]
      node ops/scripts/ci/verify-issue.mjs --all [--e2e] [--markdown]
      node ops/scripts/ci/verify-issue.mjs --list`);
}

function parseArgs(argv) {
  const flags = { all: false, e2e: false, markdown: false, list: false };
  const positional = [];
  for (const a of argv) {
    if (a === "--all") flags.all = true;
    else if (a === "--e2e") flags.e2e = true;
    else if (a === "--markdown") flags.markdown = true;
    else if (a === "--list") flags.list = true;
    else if (a.startsWith("--")) {
      console.error(`未知参数：${a}`);
      process.exit(2);
    } else positional.push(a);
  }
  if (flags.list) return { flags, issue: null };
  if (flags.all) return { flags, issue: null };
  if (positional.length !== 1 || !/^\d+$/.test(positional[0])) {
    usage();
    process.exit(2);
  }
  return { flags, issue: positional[0] };
}

function selectIssues(issue) {
  if (issue === null) return ISSUE_CHECKS_ORDER;
  if (!Object.hasOwn(ISSUE_CHECKS, issue)) {
    console.error(`Issue #${issue} 未登记验收清单（ops/scripts/ci/issue-checks.mjs）。`);
    console.error(`已登记：${ISSUE_CHECKS_ORDER.map((k) => `#${k}`).join(" ")}`);
    process.exit(1);
  }
  return [issue];
}

// Windows：npm/npx 是 .cmd shim，须 shell 解释（preflight-push 同型惯例）；
// 命令均为本仓固定 argv（清单自检保证全 string、无 shell 元字符语义），join 安全。
function runCheck(check) {
  const t0 = Date.now();
  const cmdStr = check.cmd.join(" ");
  const r = spawnSync(check.cmd[0], check.cmd.slice(1), {
    encoding: "utf8",
    shell: process.platform === "win32",
    timeout: CHECK_TIMEOUT_MS,
    // ENOBUFS（run 42323340419 实证）：spawnSync 默认 stdout+stderr 各 1MB；-t "#101"
    // 匹配整个大 describe，GH runner 多 worker 的 SQLite warning 洪峰超限炸检查。
    maxBuffer: 32 * 1024 * 1024,
  });
  const ms = Date.now() - t0;
  if (r.error) return { ok: false, ms, cmdStr, detail: String(r.error) };
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trimEnd();
  return {
    ok: r.status === 0,
    ms,
    cmdStr,
    detail: out ? out.split("\n").slice(-8).join("\n") : "",
  };
}

export function renderMarkdown(results) {
  const lines = ["## per-issue 验证报告（#151 verify-issue）", ""];
  const all = results.flatMap((r) => r.checks);
  const ran = all.filter((c) => !c.skipped);
  const failed = ran.filter((c) => !c.ok); // skipped（ok:null）不计入分母/分子
  lines.push(
    `**${ran.length - failed.length}/${ran.length} 通过**${failed.length ? ` · ❌ 失败 ${failed.length} 项` : " · 全绿 ✅"}${all.length > ran.length ? ` · ⏭️ ${all.length - ran.length} skipped` : ""}`,
    "",
  );
  for (const r of results) {
    lines.push(`### Issue #${r.issue} — ${r.title}`, "");
    lines.push("| 检查 | 结果 | 耗时 | 命令 |", "|---|---|---|---|");
    // P3-1（review #152）：表格列内 | 转义，防未来清单 name/命令带竖线破表。
    const esc = (s) => String(s).replace(/\|/g, "\\|");
    for (const c of r.checks) {
      const mark = c.skipped ? "⏭️ skipped" : c.ok ? "✅" : "❌";
      lines.push(`| ${esc(c.name)} | ${mark} | ${(c.ms / 1000).toFixed(1)}s | \`${esc(c.cmdStr)}\` |`);
    }
    lines.push("");
    for (const c of r.checks.filter((x) => !x.ok && !x.skipped)) {
      lines.push(
        `<details><summary>❌ ${c.name} 输出尾部</summary>`,
        "",
        "```",
        c.detail || "(无输出)",
        "```",
        "</details>",
        "",
      );
    }
  }
  return lines.join("\n");
}

function main() {
  const { flags, issue } = parseArgs(process.argv.slice(2));

  if (flags.list) {
    for (const k of ISSUE_CHECKS_ORDER) {
      const e = ISSUE_CHECKS[k];
      const kinds = [...new Set(e.checks.map((c) => c.kind))].join(",");
      console.log(`#${k}\t[${kinds}]\t${e.title}`);
    }
    return 0;
  }

  const results = [];
  let anyFail = false;
  for (const key of selectIssues(issue)) {
    const entry = ISSUE_CHECKS[key];
    const checks = [];
    for (const check of entry.checks) {
      if (check.kind === "e2e" && !flags.e2e) {
        checks.push({ ...check, skipped: true, ok: null, ms: 0, cmdStr: check.cmd.join(" "), detail: "" });
        console.log(`[skip] #${key} "${check.name}"（e2e，需 --e2e）`);
        continue;
      }
      process.stdout.write(`[run ] #${key} "${check.name}" … `);
      const res = runCheck(check);
      console.log(res.ok ? `✅ (${(res.ms / 1000).toFixed(1)}s)` : `❌ (${(res.ms / 1000).toFixed(1)}s)`);
      if (!res.ok) {
        anyFail = true;
        if (res.detail)
          console.log(
            res.detail
              .split("\n")
              .map((l) => `       ${l}`)
              .join("\n"),
          );
      }
      checks.push({ name: check.name, kind: check.kind, ...res });
    }
    results.push({ issue: key, title: entry.title, checks });
  }

  const total = results.flatMap((r) => r.checks);
  const ran = total.filter((c) => !c.skipped);
  const fail = ran.filter((c) => !c.ok).length;
  console.log(`\n结果：${ran.length - fail}/${ran.length} 通过，${total.filter((c) => c.skipped).length} skipped。`);

  if (flags.markdown) console.log("\n" + renderMarkdown(results));
  return anyFail ? 1 : 0;
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || "").href;
if (isMain) process.exit(main());
