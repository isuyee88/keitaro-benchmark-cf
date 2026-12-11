#!/usr/bin/env node
/**
 * run-report.mjs —— 统一「执行命令/批处理并自动回推结果」包装器。
 *
 * 目的：把「需要跑的长命令/批处理」改成 fire-and-forget：这里执行，结束后自动把
 * 成功/失败 + 项目 + 摘要 + 失败详情推给本地 webhook-receiver（-> .webhook-events.jsonl，
 * 可被 job-ledger 聚合），并把输出写到 .run-reports.jsonl。主会话不必阻塞等待，到节点读队列即可。
 *
 * 用法：
 *   node ops/scripts/dev/run-report.mjs --project <name> --label <step> [--cwd <dir>] --cmd "<shell 命令>"
 *
 * 约定：
 *   - 命令在 --cwd（默认当前目录）下用系统 shell 执行；Windows 默认 cmd.exe，else /bin/sh -c。
 *   - 结束退出码 = 内层命令退出码（失败向上可见）；同时把结果推给反馈队列。
 *   - --cmd 里的 && / || / 管道 由 shell 解析，因此可塞整段批处理。
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));

let project = "";
let label = "";
let cwd = process.cwd();
let cmd = "";
let pr = "";
let branch = "";
let sha = "";
let timeoutMs = 0;
let taskId = "";

const ARGV = process.argv.slice(2);
for (let i = 0; i < ARGV.length; i++) {
  if (ARGV[i] === "--project") project = ARGV[++i] ?? "";
  else if (ARGV[i] === "--label") label = ARGV[++i] ?? "";
  else if (ARGV[i] === "--cwd") cwd = resolve(ARGV[++i] ?? cwd);
  else if (ARGV[i] === "--pr") pr = ARGV[++i] ?? "";
  else if (ARGV[i] === "--branch") branch = ARGV[++i] ?? "";
  else if (ARGV[i] === "--sha") sha = ARGV[++i] ?? "";
  else if (ARGV[i] === "--timeout") timeoutMs = Number(ARGV[++i] ?? "0") || 0;
  else if (ARGV[i] === "--task-id") taskId = ARGV[++i] ?? "";
  else if (ARGV[i] === "--cmd") cmd = ARGV.slice(i + 1).join(" ");
}

if (!cmd) {
  console.error(
    '用法: node ops/scripts/dev/run-report.mjs --project <name> --label <step> [--cwd <dir>] --cmd "<shell 命令>"',
  );
  process.exit(2);
}

const isWin = process.platform === "win32";
const shell = isWin ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
const shellArgs = isWin ? ["/d", "/s", "/c", cmd] : ["-c", cmd];
const start = Date.now();

const repoRoot = (() => {
  for (let d = process.cwd(); ; d = resolve(d, "..")) {
    if (existsSync(resolve(d, "ops/scripts/dev/notify.mjs")) || existsSync(resolve(d, "package.json"))) return d;
    const p = resolve(d, "..");
    if (p === d) break;
  }
  return process.cwd();
})();

const child = spawn(shell, shellArgs, { cwd, stdio: ["ignore", "pipe", "pipe"], shell: false });
let outBuf = "";
let errBuf = "";
const MAX_BUFFER = 2_000_000;
const keepTail = (current, chunk) => {
  const next = current + chunk;
  return next.length > MAX_BUFFER ? next.slice(-MAX_BUFFER) : next;
};
child.stdout.on("data", (d) => (outBuf = keepTail(outBuf, d)));
child.stderr.on("data", (d) => (errBuf = keepTail(errBuf, d)));
child.on("error", (e) => {
  errBuf += (e && e.message) || String(e);
});
const timer =
  timeoutMs > 0
    ? setTimeout(() => {
        errBuf = keepTail(errBuf, `\n[run-report] timeout after ${timeoutMs}ms\n`);
        child.kill();
      }, timeoutMs)
    : null;
timer?.unref?.();

/** 推送结果到本地反馈队列（成败都推）。 */
function report(status, ms, errorDetails, summary) {
  const ok = status === "passed";
  const rec = {
    at: new Date().toISOString(),
    project,
    label,
    ok: status === "interrupted" ? null : ok,
    status,
    ms,
    summary: summary || "",
    error: errorDetails,
  };
  try {
    appendFileSync(resolve(repoRoot, ".run-reports.jsonl"), JSON.stringify(rec) + "\n", "utf8");
  } catch {}
  const args = [
    HERE + "notify.mjs",
    "--ok",
    status === "interrupted" ? "unknown" : ok ? "1" : "0",
    "--stage",
    label || "run",
    "--project",
    project || "track",
    "--summary",
    (summary || "").slice(0, 400),
  ];
  if (taskId) args.push("--task-id", taskId);
  if (status === "interrupted") args.push("--status", "interrupted");
  if (errorDetails) args.push("--error", errorDetails.slice(0, 2000));
  if (pr) args.push("--pr", pr);
  if (branch) args.push("--branch", branch);
  if (sha) args.push("--sha", sha);
  if (ms) args.push("--duration-ms", String(ms));
  const spawnNotify = spawn(process.execPath, args, { stdio: "ignore" });
  spawnNotify.unref();
}

child.on("close", (code) => {
  if (timer) clearTimeout(timer);
  const ms = Date.now() - start;
  const tailOut = outBuf.slice(-1500);
  const tailErr = errBuf.slice(-2000);
  let status = code === 0 ? "passed" : "failed";
  if (code === null || code < 0 || code === (isWin ? 0xffffffff : 255)) status = "interrupted";
  const errorDetails = status === "passed" ? undefined : tailErr || tailOut || "exit=" + code;
  const summary =
    status === "passed"
      ? `ok (${ms}ms)\n${tailOut.slice(-400)}`
      : status === "interrupted"
        ? `interrupted/unknown (exit=${code}, ${ms}ms); final summary unavailable`
        : `FAIL (exit=${code}, ${ms}ms)`;
  report(status, ms, errorDetails, summary);
  console.log(`\n[run-report] project=${project} label=${label || "-"} status=${status} ms=${ms} exit=${code}`);
  if (outBuf) console.log(outBuf);
  if (errBuf) console.error(errBuf);
  process.exit(code === null || code < 0 ? 1 : code);
});
