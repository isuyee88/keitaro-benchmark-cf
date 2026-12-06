#!/usr/bin/env node
/**
 * issue-apply.mjs —— 把「评审计划」幂等地落到 GitHub Issue。
 *
 * 为什么存在：本轮计划需要新建 5 个、改写 15+ 个、关闭/合并 4 个 issue。手工 `gh issue edit`
 * 容易覆盖原正文、重复追加、网络超时后状态不明。本脚本把操作收敛为一份 JSON manifest：
 *   - edits   ：读取原正文，追加带 marker 的「评审补充」段（已有 marker 则跳过）；
 *   - creates ：按标题去重后创建（已存在则跳过）；
 *   - comments：追加评论（同一 marker 去重由 GitHub 侧不保证，调用方只跑一次）；
 *   - closes  ：先评论再关闭；已关闭则跳过。
 *
 * 安全与边界：
 *   - 只走 `gh` CLI；不写仓库文件、不碰远端数据（issue 文本除外）。
 *   - 全部调用经 `buildGhEnv`（socks5h 代理）并做 3 次指数退避；单次 30s 超时。
 *   - 正文/评论不得含 secret、完整日志、用户数据；脚本不读取环境变量值。
 *   - `--dry-run` 只打印将要执行的命令，不调用写接口。
 *
 * 用法：
 *   node ops/scripts/dev/issue-apply.mjs --manifest tmp/issues/manifest.json [--dry-run]
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildGhEnv } from "./net-env.mjs";

const MARKER = "<!-- issue-plan-b:2026-12-06 -->";
const REPO = "isuyee88/keitaro-benchmark-cf";

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const manifestPath = arg("manifest");
const dryRun = process.argv.includes("--dry-run");
if (!manifestPath) {
  console.error("usage: node ops/scripts/dev/issue-apply.mjs --manifest <path> [--dry-run]");
  process.exit(2);
}

const root = resolve(import.meta.dirname, "../../..");
const manifest = JSON.parse(readFileSync(resolve(root, manifestPath), "utf8"));
const reportPath = resolve(root, ".issue-apply-report.jsonl");

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function gh(args, { input, allowFail = false } = {}) {
  let last = { code: 1, out: "" };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const r = spawnSync("gh", args, {
      cwd: root,
      encoding: "utf8",
      env: buildGhEnv(process.env),
      input,
      timeout: 30_000,
      windowsHide: true,
    });
    last = { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    if (last.code === 0) return last;
    if (attempt < 2) sleep(800 * 2 ** attempt);
  }
  if (allowFail) return last;
  throw new Error(`gh ${args.join(" ")} failed (${last.code})\n${last.out.slice(-1200)}`);
}

function bodyOf(number) {
  const r = gh(["issue", "view", String(number), "--repo", REPO, "--json", "body", "--jq", ".body"]);
  return r.out;
}

function labelsOf(number) {
  const r = gh(["issue", "view", String(number), "--repo", REPO, "--json", "labels", "--jq", ".labels[].name"]);
  return r.out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function writeBody(number, body) {
  const file = resolve(root, "tmp", "issues", `${number}.body.md`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body, "utf8");
  return file;
}

function appendToIssue(number, appendPath, addLabels = [], removeLabels = []) {
  const current = bodyOf(number);
  if (current.includes(MARKER)) {
    console.log(`[skip] #${number} 已有计划 B marker`);
    return { number, action: "edit", result: "skipped" };
  }
  const append = readFileSync(resolve(root, appendPath), "utf8").trim();
  const next = `${current.trimEnd()}\n\n---\n\n${MARKER}\n\n${append}\n`;
  const file = writeBody(number, next);
  const labels = [...new Set([...labelsOf(number), ...addLabels])];
  const args = ["issue", "edit", String(number), "--repo", REPO, "--body-file", file];
  if (addLabels.length) args.push("--add-label", addLabels.join(","));
  if (removeLabels.length) args.push("--remove-label", removeLabels.join(","));
  if (dryRun) {
    console.log(`[dry] gh ${args.join(" ")} labels=${labels.join(",")}`);
    return { number, action: "edit", result: "dry" };
  }
  gh(args);
  console.log(`[ok] #${number} 已追加计划 B 段落`);
  return { number, action: "edit", result: "ok" };
}

function createIssue(item) {
  const title = item.title;
  const existing = gh([
    "issue",
    "list",
    "--repo",
    REPO,
    "--state",
    "all",
    "--limit",
    "100",
    "--search",
    `${title} in:title`,
    "--json",
    "number,title",
  ]);
  let rows;
  try {
    rows = JSON.parse(existing.out);
  } catch {
    rows = [];
  }
  const hit = rows.find((row) => row.title === title);
  if (hit) {
    console.log(`[skip] 已存在 #${hit.number} ${title}`);
    return { title, action: "create", result: "skipped", number: hit.number };
  }
  const bodyFile = resolve(root, item.body);
  const args = ["issue", "create", "--repo", REPO, "--title", title, "--body-file", bodyFile];
  if (item.labels?.length) args.push("--label", item.labels.join(","));
  if (item.milestone) args.push("--milestone", item.milestone);
  if (dryRun) {
    console.log(`[dry] gh ${args.join(" ")}`);
    return { title, action: "create", result: "dry" };
  }
  const r = gh(args);
  const url = (/(https:\/\/github\.com\/\S+\/issues\/\d+)/.exec(r.out) || [])[1] || "";
  const number = url ? Number(url.split("/").pop()) : null;
  console.log(`[ok] 创建 #${number} ${title}`);
  return { title, action: "create", result: "ok", number };
}

function commentIssue(item) {
  const bodyFile = resolve(root, item.body);
  const args = ["issue", "comment", String(item.number), "--repo", REPO, "--body-file", bodyFile];
  if (dryRun) {
    console.log(`[dry] gh ${args.join(" ")}`);
    return { number: item.number, action: "comment", result: "dry" };
  }
  gh(args);
  console.log(`[ok] #${item.number} 已评论`);
  return { number: item.number, action: "comment", result: "ok" };
}

function closeIssue(item) {
  const state = gh(["issue", "view", String(item.number), "--repo", REPO, "--json", "state", "--jq", ".state"]);
  if (state.out.trim() === "CLOSED") {
    console.log(`[skip] #${item.number} 已关闭`);
    return { number: item.number, action: "close", result: "skipped" };
  }
  if (item.comment) commentIssue({ number: item.number, body: item.comment });
  const args = ["issue", "close", String(item.number), "--repo", REPO, "--reason", "completed"];
  if (dryRun) {
    console.log(`[dry] gh ${args.join(" ")}`);
    return { number: item.number, action: "close", result: "dry" };
  }
  gh(args);
  console.log(`[ok] #${item.number} 已关闭`);
  return { number: item.number, action: "close", result: "ok" };
}

const results = [];
for (const item of manifest.edits ?? []) {
  try {
    results.push(appendToIssue(item.number, item.append, item.addLabels ?? [], item.removeLabels ?? []));
  } catch (error) {
    results.push({ number: item.number, action: "edit", result: "failed", error: String(error).slice(0, 500) });
    console.error(`[FAIL] edit #${item.number}: ${error.message}`);
  }
}
for (const item of manifest.creates ?? []) {
  try {
    results.push(createIssue(item));
  } catch (error) {
    results.push({ title: item.title, action: "create", result: "failed", error: String(error).slice(0, 500) });
    console.error(`[FAIL] create ${item.title}: ${error.message}`);
  }
}
for (const item of manifest.comments ?? []) {
  try {
    results.push(commentIssue(item));
  } catch (error) {
    results.push({ number: item.number, action: "comment", result: "failed", error: String(error).slice(0, 500) });
    console.error(`[FAIL] comment #${item.number}: ${error.message}`);
  }
}
for (const item of manifest.closes ?? []) {
  try {
    results.push(closeIssue(item));
  } catch (error) {
    results.push({ number: item.number, action: "close", result: "failed", error: String(error).slice(0, 500) });
    console.error(`[FAIL] close #${item.number}: ${error.message}`);
  }
}

const summary = {
  at: new Date().toISOString(),
  dryRun,
  total: results.length,
  ok: results.filter((r) => r.result === "ok").length,
  skipped: results.filter((r) => r.result === "skipped").length,
  failed: results.filter((r) => r.result === "failed").length,
  results,
};
mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, JSON.stringify(summary) + "\n", { encoding: "utf8", flag: "a" });
console.log(JSON.stringify({ total: summary.total, ok: summary.ok, skipped: summary.skipped, failed: summary.failed }));
if (summary.failed > 0) process.exit(1);
