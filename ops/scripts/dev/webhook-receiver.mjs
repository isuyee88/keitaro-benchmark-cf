#!/usr/bin/env node
/**
 * webhook-receiver.mjs —— 接收 GitHub webhook 并落到本地 JSONL 队列（配合 Cloudflare Tunnel 使用）。
 *
 * 为什么需要：DSH GUI 只监听 127.0.0.1:6978（回环），GitHub 的 webhook 打不进来。
 * 用 cloudflared 把本机的这个接收器暴露成一个公网 HTTPS 端点，GitHub 就能**主动推送**
 * CI/PR/部署事件，agent 不再需要反复轮询 GitHub API（省额度、降延迟、agent 未运行时也不丢事件）。
 *
 * 安全设计（暴露公网端口，必须做）：
 *   1. 只绑定 127.0.0.1 —— 公网流量只能经 cloudflared 进来，不直接暴露端口。
 *   2. **强制 HMAC-SHA256 校验**（X-Hub-Signature-256），密钥来自 GITHUB_WEBHOOK_SECRET；
 *      未配置密钥时**拒绝启动**（不允许裸奔）。
 *   3. 常量时间比较（crypto.timingSafeEqual），避免签名比较的时序侧信道。
 *   4. 只接受 POST /github；其它路径一律 404。
 *   5. 请求体上限 1 MiB；每 IP 简单令牌桶限流（防被刷爆磁盘）。
 *   6. 只把**校验通过**的事件写入队列，文件名按月分片，便于轮转。
 *
 * 用法：
 *   GITHUB_WEBHOOK_SECRET=xxx node ops/scripts/dev/webhook-receiver.mjs [--port 8788] [--out .webhook-events.jsonl]
 *
 * 输出队列：每行一个 JSON { receivedAt, event, delivery, action, pr, sha, conclusion, raw }
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";

import { appendEvent, repoRoot } from "./agent-inbox.mjs";
import { applyRound } from "./issue-round.mjs";

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PORT = Number(arg("port", "8788"));
const OUT = resolve(arg("out", ".webhook-events.jsonl"));
const SECRET = process.env.GITHUB_WEBHOOK_SECRET ?? "";
const INBOX_ROOT = process.env.AGENT_INBOX_ROOT || repoRoot(process.cwd());
const MAX_BODY = 1024 * 1024;
/** 每 IP 每分钟允许的事件数（GitHub 单次推送量很小，20 足够）。 */
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;

if (!SECRET) {
  console.error("[webhook] 拒绝启动：必须设置 GITHUB_WEBHOOK_SECRET（不允许无签名校验地暴露公网端口）。");
  process.exit(1);
}

mkdirSync(dirname(OUT), { recursive: true });

/** 极简令牌桶：ip -> 窗口起点 + 计数。 */
const buckets = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const b = buckets.get(ip);
  if (!b || now - b.start > RATE_WINDOW_MS) {
    buckets.set(ip, { start: now, n: 1 });
    return false;
  }
  b.n += 1;
  return b.n > RATE_LIMIT;
}

/** GitHub 签名格式：`sha256=<hex>`。常量时间比较。 */
function verifySignature(rawBody, header) {
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", SECRET).update(rawBody).digest();
  let provided;
  try {
    provided = Buffer.from(header.slice("sha256=".length), "hex");
  } catch {
    return false;
  }
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/** 校验本地脚本通知令牌（x-local-token），防止经 Cloudflare Tunnel 公网误触 /local。 */
function verifyLocalToken(header) {
  if (!header || typeof header !== "string") return false;
  const a = Buffer.from(header, "utf8");
  const b = Buffer.from(SECRET, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function validLocalResult(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const { ok, status } = payload;
  switch (status) {
    case undefined:
      // 旧发端只发送布尔 ok，不发送 status。
      return typeof ok === "boolean";
    case "passed":
      return ok === true;
    case "failed":
      return ok === false;
    case "interrupted":
    case "unknown":
      return ok === null;
    default:
      return false;
  }
}

/** 提取后续处理最常用的字段，避免下游反复解析原始 payload。 */
function summarize(event, delivery, payload) {
  const pr = payload?.pull_request;
  const run = payload?.workflow_run;
  const job = payload?.workflow_job;
  const isDeployCompleted = run?.name === "deploy" && payload?.action === "completed";
  const durationSec =
    run?.created_at && run?.updated_at
      ? Math.max(0, Math.round((Date.parse(run.updated_at) - Date.parse(run.created_at)) / 1000))
      : null;
  const deployNotShipped =
    isDeployCompleted && (run?.conclusion !== "success" || (durationSec !== null && durationSec < 25));
  return {
    receivedAt: new Date().toISOString(),
    event,
    delivery,
    action: payload?.action ?? run?.conclusion ?? null,
    pr: pr?.number ?? run?.pull_requests?.[0]?.number ?? null,
    sha: pr?.head?.sha ?? run?.head_sha ?? job?.head_sha ?? payload?.after ?? null,
    ...(pr
      ? {
          headSha: pr.head?.sha ?? null,
          previousHeadSha: payload.before ?? null,
          merged: pr.merged ?? null,
          mergeSha: pr.merged === true ? (pr.merge_commit_sha ?? null) : null,
        }
      : {}),
    updatedAt: pr?.updated_at ?? run?.updated_at ?? job?.completed_at ?? job?.started_at ?? job?.created_at ?? null,
    conclusion: run?.conclusion ?? null,
    workflow: run?.name ?? job?.workflow_name ?? null,
    runId: run?.id ?? job?.run_id ?? null,
    runNumber: run?.run_number ?? null,
    headBranch: run?.head_branch ?? pr?.head?.ref ?? null,
    attempt: run?.run_attempt ?? job?.run_attempt ?? null,
    ...(job ? { jobs: [{ name: job.name, conclusion: job.conclusion, status: job.status }] } : {}),
    ...(isDeployCompleted
      ? {
          deployStatus: deployNotShipped ? "WORKFLOW_NEEDS_REVIEW" : "WORKFLOW_SUCCEEDED",
          durationSec,
          ...(deployNotShipped
            ? { deployAlert: `deploy #${run?.run_number ?? "?"} workflow 需复核 (${run?.conclusion}, ${durationSec}s)` }
            : {}),
        }
      : {}),
    repo: payload?.repository?.full_name ?? null,
    url: pr?.html_url ?? run?.html_url ?? null,
  };
}

const server = createServer((req, res) => {
  const ip = req.socket.remoteAddress ?? "unknown";

  // 健康检查：供 tunnel/运维探活，不含任何敏感信息。
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, queue: OUT }));
    return;
  }

  if (req.method !== "POST" || (req.url !== "/github" && req.url !== "/local")) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }

  if (rateLimited(ip)) {
    res.writeHead(429, { "retry-after": "60", "content-type": "text/plain" });
    res.end("rate limited");
    return;
  }

  const chunks = [];
  let size = 0;
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BODY) {
      res.writeHead(413, { "content-type": "text/plain" });
      res.end("payload too large");
      req.destroy();
      return;
    }
    chunks.push(c);
  });

  req.on("end", () => {
    if (res.writableEnded) return;
    const rawBody = Buffer.concat(chunks);
    const isLocal = req.url === "/local";
    const authed = isLocal
      ? verifyLocalToken(req.headers["x-local-token"])
      : verifySignature(rawBody, req.headers["x-hub-signature-256"]);
    if (!authed) {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("bad signature");
      return;
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      payload = {};
    }

    if (isLocal && !validLocalResult(payload)) {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("invalid local result");
      return;
    }

    const record = isLocal
      ? {
          receivedAt: new Date().toISOString(),
          updatedAt: payload?.at ?? null,
          event: "local_check",
          source: "local",
          kind: payload?.kind ?? payload?.stage ?? "unknown",
          project: payload?.project ?? "track",
          stage: payload?.stage ?? "unknown",
          title: payload?.title ?? null,
          branch: payload?.branch ?? null,
          pr: payload?.pr ?? null,
          sha: payload?.sha ?? null,
          taskId: payload?.taskId ?? null,
          status: payload?.status ?? null,
          ok: payload.ok,
          summary: payload?.summary ?? null,
          durationMs: payload?.durationMs ?? null,
          error: payload?.error ?? null,
        }
      : summarize(
          String(req.headers["x-github-event"] ?? "unknown"),
          String(req.headers["x-github-delivery"] ?? ""),
          payload,
        );
    try {
      appendFileSync(OUT, JSON.stringify(record) + "\n", "utf8");
    } catch (e) {
      console.error("[webhook] 队列写入失败：" + (e instanceof Error ? e.message : String(e)));
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("queue write failed");
      return;
    }
    // 耐久收件箱：Agent 用 `agent-inbox wait` 消费；与 JSONL 双写，兼容旧读法。
    try {
      appendEvent(
        {
          source: isLocal ? "local" : "github",
          kind: record.kind ?? record.event ?? "event",
          ...record,
          at: record.receivedAt,
        },
        INBOX_ROOT,
      );
    } catch (e) {
      console.error("[webhook] inbox 写入失败：" + (e instanceof Error ? e.message : String(e)));
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("inbox write failed");
      return;
    }
    try {
      applyRound({ root: INBOX_ROOT, optional: true });
    } catch (e) {
      console.error(
        "[webhook] issue-round 更新失败，可通过 apply 重放：" + (e instanceof Error ? e.message : String(e)),
      );
    }

    console.log(
      isLocal
        ? `[webhook] local/${record.stage} ok=${record.ok} branch=${record.branch ?? "-"} -> queued`
        : record.deployAlert
          ? `[webhook] ⚠ ${record.deployAlert} -> queued`
          : `[webhook] ${record.event}/${record.action ?? "-"} pr=${record.pr ?? "-"} -> queued`,
    );
    res.writeHead(202, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[webhook] listening on 127.0.0.1:${server.address().port}`);
  console.log(`[webhook] queue: ${OUT}`);
  console.log(`[webhook] 下一步：cloudflared 暴露本端口 + 在 GitHub 仓库 Settings→Webhooks 填该 URL 与同一 secret`);
});
