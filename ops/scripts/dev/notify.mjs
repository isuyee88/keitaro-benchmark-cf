#!/usr/bin/env node
/**
 * notify.mjs —— 通用“本地脚本执行反馈”推手（0 等待，成败皆回推）。
 *
 * 目的：让任何本地脚本（测试 / 工作脚本 / 一次性任务）执行完毕后，把结果推送到本地
 * webhook-receiver（127.0.0.1:8788/local），由它入队 .webhook-events.jsonl；
 * 主会话 / job-ledger 每轮读取该队列即得到“哪个项目 / 哪一步 / 成败 / 摘要 / 失败详情”。
 * 失败带详细日志（--error，自动截断），成功带 project+summary 可索引信息。
 *
 * 用法：
 *   node ops/scripts/dev/notify.mjs --ok 1 --stage verify --project track \
 *        --summary "lint+typecheck 通过" [--error "curl 失败详情…"]
 *   --ok 0 视为失败；--ok 1 视为成功。
 *
 * 鉴权与约束同 module-deliver.notifyLocalWebhook：
 *   - secret 取 $LOCAL_WEBHOOK_URL / $GITHUB_WEBHOOK_SECRET，缺时读 ~/.dsh/github-webhook-secret.txt；
 *   - 仅推送，绝不影响调用方退出码；推送本身失败静默忽略。
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { appendEvent } from "./agent-inbox.mjs";

function arg(name, fallback = "") {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const status = arg("status", "");
const okValue = arg("ok", "0");
const interrupted = status === "interrupted" || okValue === "unknown";
const ok = interrupted ? null : Number(okValue) === 1;
const stage = arg("stage", "local");
const project = arg("project", "track");
const summary = arg("summary", "");
const error = (arg("error", "") || "").slice(0, 2000);
const branch = arg("branch", "");
const pr = arg("pr", "");
const sha = arg("sha", "");
const durationMs = Number(arg("duration-ms", "0")) || null;

const payload = {
  stage,
  project,
  kind: arg("kind", stage),
  ok,
  status: status || (interrupted ? "interrupted" : ok ? "passed" : "failed"),
  at: new Date().toISOString(),
  ...(arg("task-id") ? { taskId: arg("task-id") } : {}),
  ...(branch ? { branch } : {}),
  ...(pr ? { pr: Number(pr) } : {}),
  ...(sha ? { sha } : {}),
  ...(durationMs ? { durationMs } : {}),
  ...(summary ? { summary } : {}),
  ...(error ? { error } : {}),
};

// 先写耐久收件箱：receiver 不在时也不丢事件。
try {
  appendEvent({ source: "local", ...payload });
} catch (e) {
  console.warn(`[notify] inbox append 失败：${e instanceof Error ? e.message : String(e)}`);
}

const url = process.env.LOCAL_WEBHOOK_URL || "http://127.0.0.1:8788/local";
let secret = process.env.GITHUB_WEBHOOK_SECRET || "";
if (!secret) {
  try {
    secret = readFileSync(resolve(homedir(), ".dsh", "github-webhook-secret.txt"), "utf8").trim();
  } catch {
    secret = "";
  }
}
if (!secret) {
  console.log(
    `[notify] queued ${interrupted ? "interrupted/unknown" : ok ? "ok" : "FAIL"} stage=${stage} project=${project} (no secret)`,
  );
  process.exit(0);
}

spawnSync(
  process.execPath,
  [
    "-e",
    `fetch(${JSON.stringify(url)},{method:"POST",headers:{"content-type":"application/json","x-local-token":${JSON.stringify(secret)}},body:${JSON.stringify(JSON.stringify(payload))}}).catch((e)=>{})`,
  ],
  { cwd: process.cwd(), encoding: "utf8", timeout: 4000, stdio: "ignore" },
);
// 推送结果不决定脚本成败；控制台给一行提示便于人工排查。
console.log(`[notify] ${interrupted ? "interrupted/unknown" : ok ? "ok" : "FAIL"} stage=${stage} project=${project}`);
