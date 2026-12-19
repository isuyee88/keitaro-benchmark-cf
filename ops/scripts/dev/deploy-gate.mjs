#!/usr/bin/env node
// deploy-gate.mjs —— 自动部署门禁的阻塞/非阻塞判定（#1196 D10 F3）。
//
// 为什么单独成脚本：`deploy.yml` 曾用任务名子串（*e2e* | *perf* | *non-blocking*）判定非阻塞，
// 改名/新增 job 会静默改变发布策略（一个名字里带 perf 的阻塞门禁会被误放行）。本脚本改为复用
// `delivery-gates.mjs` 的 canonical 映射：
//   - REQUIRED_GATES（quality / ops / qa / unit / cloudflare）失败 → 阻塞；
//   - NON_BLOCKING（e2e / perf / codex）失败 → 允许；
//   - 未映射的 job 名 → **视为阻塞（fail-closed）**，避免新门禁默认被放行。
//
// 用法：`gh api .../jobs --jq '[.jobs[] | select(...)]' | node ops/scripts/dev/deploy-gate.mjs`
// 退出码：0 = 所有失败/取消任务均为 canonical 非阻塞；1 = 存在阻塞或未知任务。
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyChecks, NON_BLOCKING, REQUIRED_GATES } from "./delivery-gates.mjs";

/** 把失败/取消的 job 名列表转换成部署门禁判定。 */
export function classifyDeployGate(names) {
  const jobs = Array.isArray(names) ? names.map((name) => String(name ?? "")) : [];
  const state = classifyChecks(jobs.map((name) => ({ name, conclusion: "FAILURE" })));
  const unknown = state.rows.filter(
    (row) => row.conclusion === "FAILURE" && !REQUIRED_GATES.includes(row.gate) && !NON_BLOCKING.includes(row.gate),
  );
  const blocking = [...state.blockingFail, ...unknown];
  return {
    blocking: blocking.map((row) => row.name),
    allowed: state.nonBlockingFail.map((row) => row.name),
    unknown: unknown.map((row) => row.name),
  };
}

const readStdin = () => (process.stdin.isTTY ? "" : readFileSync(0, "utf8"));

function runCli(argv) {
  let raw;
  const jobsFlag = argv.find((arg) => arg.startsWith("--jobs="));
  if (jobsFlag) raw = jobsFlag.slice("--jobs=".length);
  else if (argv.includes("--jobs")) {
    const index = argv.indexOf("--jobs");
    raw = argv[index + 1] ?? "";
  } else raw = readStdin();

  let names;
  try {
    const parsed = JSON.parse(String(raw || "[]").trim());
    names = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    console.error("[deploy-gate] fail closed: expected a JSON array of failed/cancelled job names");
    return 1;
  }

  const result = classifyDeployGate(names);
  if (result.allowed.length) console.log(`[deploy-gate] non-blocking (canonical): ${result.allowed.join(", ")}`);
  if (result.unknown.length)
    console.error(`[deploy-gate] unknown job names (treated as blocking): ${result.unknown.join(", ")}`);
  if (result.blocking.length) {
    console.error(`[deploy-gate] blocking failed/cancelled jobs: ${result.blocking.join(", ")}`);
    return 1;
  }
  console.log("[deploy-gate] all failed/cancelled jobs are canonical non-blocking (e2e/perf/codex); deploy allowed");
  return 0;
}

const invoked = process.argv[1] ? realpathSync(resolve(process.argv[1])) : "";
const self = realpathSync(fileURLToPath(import.meta.url));
if (invoked === self) process.exitCode = runCli(process.argv.slice(2));
