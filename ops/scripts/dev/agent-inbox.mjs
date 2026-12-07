#!/usr/bin/env node
/**
 * agent-inbox.mjs —— 本地事件收件箱（零等待反馈的耐久层）。
 *
 * 为什么存在：`webhook-receiver`/`notify.mjs` 只把结果写进 `.webhook-events.jsonl`，
 * Agent 需要主动轮询；receiver 不在时本地脚本的失败会丢。本模块把事件落成**一个事件一个文件**
 * （原子 rename），并提供 `wait` 命令：Agent 把它作为后台 job 启动，事件到达时进程退出，
 * DSH 的 job 完成通知即可把结果带回会话。
 *
 * 设计约束：
 *   - 不写 DSH 会话/内部存储，只写仓库下 `.agent-inbox/`（已 gitignore）。
 *   - 原子写：临时文件 + rename；并发 append 不互相覆盖。
 *   - 事件正文由调用方负责脱敏；本模块只做长度上限（32KB）与必填字段归一。
 *   - `wait` 不 ack；调用方读完后 `ack --id`，避免处理失败时丢事件。
 *
 * 用法：
 *   node ops/scripts/dev/agent-inbox.mjs append --json '{"kind":"tests","ok":false,...}'
 *   node ops/scripts/dev/agent-inbox.mjs tail --limit 20
 *   node ops/scripts/dev/agent-inbox.mjs wait --timeout 900
 *   node ops/scripts/dev/agent-inbox.mjs ack --id <event-id>
 *   node ops/scripts/dev/agent-inbox.mjs prune --days 30
 *   node ops/scripts/dev/agent-inbox.mjs status
 *
 * 退出码：0 有事件；3 idle（wait 超时）；1 错误。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

import { buildGhEnv } from "./net-env.mjs";

const MAX_EVENT_BYTES = 32 * 1024;
const ACK_KEEP = 2000;

export function repoRoot(start = process.cwd()) {
  let current = resolve(start);
  for (;;) {
    if (existsSync(join(current, "package.json")) && existsSync(join(current, "ops/scripts/dev"))) return current;
    const parent = dirname(current);
    if (parent === current) return resolve(start);
    current = parent;
  }
}

export function inboxPaths(root = repoRoot()) {
  const base = join(root, ".agent-inbox");
  return {
    base,
    queue: join(base, "queue"),
    ack: join(base, "acked.json"),
  };
}

function ensure(paths) {
  mkdirSync(paths.queue, { recursive: true });
}

function normalize(event) {
  const now = new Date().toISOString();
  const id = typeof event.id === "string" && event.id ? event.id : randomUUID();
  const record = {
    v: 1,
    source: "local",
    kind: event.kind ?? event.stage ?? "event",
    project: "track",
    ...event,
    id,
    at: typeof event.at === "string" && event.at ? event.at : now,
  };
  const text = JSON.stringify(record);
  if (Buffer.byteLength(text, "utf8") > MAX_EVENT_BYTES) {
    const trimmed = {
      ...record,
      summary: String(record.summary ?? "").slice(0, 2000),
      error: String(record.error ?? "").slice(0, 2000),
      truncated: true,
    };
    return trimmed;
  }
  return record;
}

let appendSeq = 0;

/** 追加一个事件；返回 id。并发安全（唯一文件名 + 原子 rename），同毫秒内靠单调序列保序。 */
export function appendEvent(event, root = repoRoot()) {
  const paths = inboxPaths(root);
  ensure(paths);
  const record = normalize(event);
  const stamp = String(Date.parse(record.at) || Date.now()).padStart(13, "0");
  const seq = String((appendSeq += 1) % 10000).padStart(4, "0");
  // id 可能含 `:`（如 reconcile:run:123:success）——Windows 文件名不允许，必须净化；id 本身保留在 JSON 里。
  const safeId = String(record.id)
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .slice(0, 120);
  const file = join(paths.queue, `${stamp}-${seq}-${safeId}.json`);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(record) + "\n", "utf8");
  renameSync(tmp, file);
  return record.id;
}

export function listEvents(root = repoRoot()) {
  const paths = inboxPaths(root);
  if (!existsSync(paths.queue)) return [];
  return readdirSync(paths.queue)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      try {
        return JSON.parse(readFileSync(join(paths.queue, name), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function readAcked(root) {
  const paths = inboxPaths(root);
  if (!existsSync(paths.ack)) return [];
  try {
    const parsed = JSON.parse(readFileSync(paths.ack, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function ackEvent(id, root = repoRoot()) {
  const paths = inboxPaths(root);
  ensure(paths);
  const acked = readAcked(root);
  if (!acked.includes(id)) acked.push(id);
  const trimmed = acked.slice(-ACK_KEEP);
  writeFileSync(paths.ack, JSON.stringify(trimmed), "utf8");
  return trimmed.length;
}

export function unackedEvents(root = repoRoot()) {
  const acked = new Set(readAcked(root));
  return listEvents(root).filter((event) => !acked.has(event.id));
}

/** 等待第一条未 ack 事件；超时返回 null。 */
export async function waitForEvent({ root = repoRoot(), timeoutMs = 900_000, pollMs = 250 } = {}) {
  const deadline = Date.now() + Math.max(1, timeoutMs);
  for (;;) {
    const first = unackedEvents(root)[0];
    if (first) return first;
    if (Date.now() >= deadline) return null;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, pollMs));
  }
}

export function prune(root = repoRoot(), days = 30) {
  const paths = inboxPaths(root);
  if (!existsSync(paths.queue)) return { removed: 0 };
  const cutoff = Date.now() - Math.max(0, days) * 86_400_000;
  let removed = 0;
  for (const name of readdirSync(paths.queue)) {
    if (!name.endsWith(".json")) continue;
    const stamp = Number(name.slice(0, 13));
    if (Number.isFinite(stamp) && stamp < cutoff) {
      try {
        unlinkSync(join(paths.queue, name));
        removed += 1;
      } catch {
        /* 删除失败不影响队列 */
      }
    }
  }
  return { removed };
}

/**
 * 由 GitHub 状态推导「应当存在」的事件（纯函数，便于单测）。
 *
 * 用途：cloudflared / webhook-receiver 挂掉时事件会丢；reconcile 用 GitHub API 补齐缺口。
 * id 用稳定串（`reconcile:run:<id>:<conclusion>` / `reconcile:pr:<number>`），重复执行不产生重复事件。
 */
export function planReconcileEvents({ runs = [], prs = [], sinceMs = 0, existingIds = new Set() }) {
  const planned = [];
  for (const run of runs) {
    if (run?.status !== "completed") continue;
    const updated = Date.parse(run.updatedAt ?? "");
    if (!Number.isFinite(updated) || updated < sinceMs) continue;
    const id = `reconcile:run:${run.databaseId}:${run.conclusion}`;
    if (existingIds.has(id)) continue;
    planned.push({
      id,
      source: "reconcile",
      kind: run.name === "deploy" ? "deploy" : "ci",
      project: "track",
      workflow: run.name ?? null,
      runId: run.databaseId ?? null,
      sha: run.headSha ?? null,
      branch: run.headBranch ?? null,
      ok: run.conclusion === "success",
      summary: `${run.name ?? "workflow"} ${run.conclusion}`,
      url: run.url ?? null,
      at: run.updatedAt,
    });
  }
  for (const pr of prs) {
    const merged = Date.parse(pr?.mergedAt ?? "");
    if (!Number.isFinite(merged) || merged < sinceMs) continue;
    const id = `reconcile:pr:${pr.number}`;
    if (existingIds.has(id)) continue;
    planned.push({
      id,
      source: "reconcile",
      kind: "merge",
      project: "track",
      pr: pr.number ?? null,
      branch: pr.headRefName ?? null,
      sha: pr.mergeCommit?.oid ?? null,
      ok: true,
      summary: `PR #${pr.number} merged`,
      url: pr.url ?? null,
      at: pr.mergedAt,
    });
  }
  return planned;
}

function ghJson(args) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const r = spawnSync("gh", args, {
      encoding: "utf8",
      env: buildGhEnv(process.env),
      timeout: 30_000,
      windowsHide: true,
    });
    if (r.status === 0) {
      try {
        return JSON.parse(r.stdout);
      } catch {
        return [];
      }
    }
    if (attempt < 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 * 2 ** attempt);
  }
  throw new Error(`gh ${args.join(" ")} 失败（3 次重试后）`);
}

/** 用 GitHub API 补齐丢失的 CI / 合并 / 部署事件；返回新增条数。 */
export function reconcile({ root = repoRoot(), repo = "isuyee88/keitaro-benchmark-cf", sinceMinutes = 60 } = {}) {
  const sinceMs = Date.now() - Math.max(1, sinceMinutes) * 60_000;
  const runs = ghJson([
    "run",
    "list",
    "--repo",
    repo,
    "--limit",
    "40",
    "--json",
    "databaseId,name,status,conclusion,headSha,headBranch,createdAt,updatedAt,url",
  ]);
  const prs = ghJson([
    "pr",
    "list",
    "--repo",
    repo,
    "--state",
    "merged",
    "--limit",
    "20",
    "--json",
    "number,mergedAt,headRefName,mergeCommit,url",
  ]);
  const existingIds = new Set(listEvents(root).map((event) => event.id));
  const planned = planReconcileEvents({ runs, prs, sinceMs, existingIds });
  for (const event of planned) appendEvent(event, root);
  return planned.length;
}

function readJsonArg() {
  const index = process.argv.indexOf("--json");
  if (index >= 0 && process.argv[index + 1]) return JSON.parse(process.argv[index + 1]);
  const fileIndex = process.argv.indexOf("--file");
  if (fileIndex >= 0 && process.argv[fileIndex + 1]) {
    return JSON.parse(readFileSync(resolve(process.argv[fileIndex + 1]), "utf8"));
  }
  return null;
}

function arg(name, fallback = "") {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback;
}

async function main() {
  const command = process.argv[2];
  const root = arg("root", repoRoot());
  if (command === "append") {
    const event = readJsonArg();
    if (!event) throw new Error("append 需要 --json 或 --file");
    const id = appendEvent(event, root);
    console.log(JSON.stringify({ ok: true, id }));
    return;
  }
  if (command === "tail") {
    const limit = Math.max(1, Math.min(100, Number(arg("limit", "20")) || 20));
    const events = unackedEvents(root).slice(0, limit);
    console.log(JSON.stringify({ ok: true, count: events.length, events }, null, 2));
    return;
  }
  if (command === "wait") {
    const timeout = Number(arg("timeout", "900")) * 1000;
    const event = await waitForEvent({ root, timeoutMs: Number.isFinite(timeout) ? timeout : 900_000 });
    if (!event) {
      console.log(JSON.stringify({ ok: true, idle: true }));
      process.exitCode = 3;
      return;
    }
    console.log(JSON.stringify({ ok: true, event }, null, 2));
    return;
  }
  if (command === "ack") {
    const id = arg("id");
    const all = process.argv.includes("--all");
    if (!id && !all) throw new Error("ack 需要 --id 或 --all");
    if (all) {
      const pending = unackedEvents(root).map((event) => event.id);
      for (const pendingId of pending) ackEvent(pendingId, root);
      console.log(JSON.stringify({ ok: true, acked: pending.length }));
      return;
    }
    const count = ackEvent(id, root);
    console.log(JSON.stringify({ ok: true, acked: count }));
    return;
  }
  if (command === "prune") {
    const days = Number(arg("days", "30"));
    console.log(JSON.stringify({ ok: true, ...prune(root, Number.isFinite(days) ? days : 30) }));
    return;
  }
  if (command === "reconcile") {
    const sinceMinutes = Number(arg("since", "60"));
    const repo = arg("repo", "isuyee88/keitaro-benchmark-cf");
    const appended = reconcile({ root, repo, sinceMinutes: Number.isFinite(sinceMinutes) ? sinceMinutes : 60 });
    console.log(JSON.stringify({ ok: true, appended }));
    return;
  }
  if (command === "status") {
    const events = listEvents(root);
    const unacked = unackedEvents(root);
    console.log(
      JSON.stringify(
        { ok: true, total: events.length, unacked: unacked.length, last: unacked.at(-1) ?? null },
        null,
        2,
      ),
    );
    return;
  }
  console.error(
    "用法: node ops/scripts/dev/agent-inbox.mjs <append|tail|wait|ack|prune|status|reconcile> [--json ...] [--timeout 900] [--id ... | --all] [--days 30] [--since 60]",
  );
  process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((error) => {
    console.error(`[agent-inbox] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
