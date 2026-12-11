/**
 * webhook-receiver 集成测试。
 *
 * 这个接收器会被 Cloudflare Tunnel 暴露到公网，所以「无签名/错签名一律拒绝」
 * 是必须锁死的行为 —— 用真实 HTTP 往返验证，而不是单测桩。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { listEvents } from "./agent-inbox.mjs";

const RECEIVER = resolve(import.meta.dirname, "webhook-receiver.mjs");
const SECRET = "test-webhook-secret";

function sign(body) {
  return "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex");
}

async function readAddress(child) {
  let output = "";
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    const address = /listening on (127\.0\.0\.1:\d+)\r?\n/.exec(output)?.[1];
    if (address) return `http://${address}`;
  }
  throw new Error("receiver exited before it started listening");
}

async function startReceiver(t) {
  const dir = mkdtempSync(join(tmpdir(), "wh-"));
  const out = join(dir, "events.jsonl");
  const child = spawn(process.execPath, [RECEIVER, "--port", "0", "--out", out], {
    env: { ...process.env, GITHUB_WEBHOOK_SECRET: SECRET, AGENT_INBOX_ROOT: dir },
    stdio: ["ignore", "pipe", "pipe"],
  });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const BASE = await readAddress(child);
  child.stdout.resume();
  child.stderr.resume();
  return { BASE, dir, out };
}

function postLocal(base, body) {
  return fetch(base + "/local", {
    method: "POST",
    headers: { "content-type": "application/json", "x-local-token": SECRET },
    body,
  });
}

test("webhook receiver: 签名校验 / 拒绝伪造 / 入队", { timeout: 15_000 }, async (t) => {
  const { BASE, dir, out } = await startReceiver(t);

  // 1) 合法签名 → 202 + 入队
  const payload = JSON.stringify({
    action: "completed",
    repository: { full_name: "isuyee88/keitaro-benchmark-cf" },
    workflow_run: { name: "ci", conclusion: "success", head_sha: "abc123", pull_requests: [{ number: 42 }] },
  });
  const ok = await fetch(`${BASE}/github`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": "workflow_run",
      "x-github-delivery": "d-1",
      "x-hub-signature-256": sign(payload),
    },
    body: payload,
  });
  assert.equal(ok.status, 202);

  // 2) 错签名 → 401，且不写队列
  const bad = await fetch(`${BASE}/github`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": "workflow_run",
      "x-hub-signature-256": "sha256=" + "0".repeat(64),
    },
    body: payload,
  });
  assert.equal(bad.status, 401);

  // 3) 无签名 → 401
  const none = await fetch(`${BASE}/github`, { method: "POST", body: payload });
  assert.equal(none.status, 401);

  // 4) 非 /github 路径 → 404
  const wrongPath = await fetch(`${BASE}/`, { method: "POST", body: payload });
  assert.equal(wrongPath.status, 404);

  // 5) /local 令牌校验：无/错令牌拒绝 401，合法 x-local-token 写入 local_check
  const localBad = await fetch(`${BASE}/local`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-local-token": "wrong" },
    body: JSON.stringify({ stage: "verify", ok: false, error: "ts error" }),
  });
  assert.equal(localBad.status, 401);

  const localOk = await fetch(`${BASE}/local`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-local-token": SECRET },
    body: JSON.stringify({ stage: "tests", branch: "feat/x", ok: false, error: "1 failed" }),
  });
  assert.equal(localOk.status, 202);

  // 6) JSONL 兼容队列保留合法 GitHub 与 local 事件，inbox 同时接收 round 事件
  assert.ok(existsSync(out), "队列文件应已创建");
  const lines = readFileSync(out, "utf8").trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 2);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.event, "workflow_run");
  assert.equal(rec.pr, 42);
  assert.equal(rec.sha, "abc123");
  assert.equal(rec.conclusion, "success");
  assert.equal(rec.workflow, "ci");
  const localRec = JSON.parse(lines[1]);
  assert.equal(localRec.event, "local_check");
  assert.equal(localRec.stage, "tests");
  assert.equal(localRec.ok, false);
  assert.equal(localRec.error, "1 failed");
  const round = join(dir, ".gstack", "issue-round");
  mkdirSync(round, { recursive: true });
  writeFileSync(
    join(round, "round-state.json"),
    JSON.stringify({
      schema: 1,
      tasks: [{ id: "tests", pr: 42, headSha: "a".repeat(40) }],
    }),
  );
  const repository = { full_name: "isuyee88/keitaro-benchmark-cf" };
  async function post(event, body) {
    const payload = JSON.stringify(body);
    return fetch(`${BASE}/github`, {
      method: "POST",
      headers: {
        "x-github-event": event,
        "x-github-delivery": event,
        "x-hub-signature-256": sign(payload),
      },
      body: payload,
    });
  }
  const head = "a".repeat(40);
  const merge = "b".repeat(40);
  const prEvent = await post("pull_request", {
    repository,
    action: "closed",
    pull_request: { number: 42, head: { sha: head }, merged: true, merge_commit_sha: merge },
  });
  assert.equal(prEvent.status, 202);
  const appendedLines = readFileSync(out, "utf8").trim().split("\n").filter(Boolean);
  assert.equal(appendedLines.length, 3);
  assert.equal(JSON.parse(appendedLines.at(-1)).mergeSha, merge);
  const jobEvent = await post("workflow_job", {
    repository,
    action: "completed",
    workflow_job: {
      status: "completed",
      name: "ops extra",
      workflow_name: "ci",
      run_id: 82,
      run_attempt: 1,
      head_sha: head,
      conclusion: "failure",
    },
  });
  assert.equal(jobEvent.status, 202);
  const inboxEvents = listEvents(dir);
  assert.ok(inboxEvents.some((item) => item.event === "pull_request" && item.mergeSha === merge));
  const job = inboxEvents.find((item) => item.event === "workflow_job");
  assert.deepEqual(
    { repo: job.repo, runId: job.runId, attempt: job.attempt, sha: job.sha, jobs: job.jobs },
    {
      repo: repository.full_name,
      runId: 82,
      attempt: 1,
      sha: head,
      jobs: [{ name: "ops extra", conclusion: "failure", status: "completed" }],
    },
  );
  const todo = readFileSync(join(round, "TODO.md"), "utf8");
  assert.match(todo, new RegExp(`PR #42 merged.*${merge}`));
  assert.match(todo, /ops extra · FAILURE · unmapped/);
  assert.match(todo, /deployment evidence pending/);
});

test("webhook receiver: 本地结果拒绝非法形状且保留旧布尔格式和不确定状态", { timeout: 15_000 }, async (t) => {
  const { BASE, dir, out } = await startReceiver(t);
  for (const body of [
    '{"ok":"false"}',
    "{",
    "null",
    "[]",
    "{}",
    '{"ok":0}',
    '{"ok":null}',
    '{"ok":true,"status":null}',
    '{"ok":true,"status":"success"}',
    '{"ok":false,"status":"passed"}',
    '{"ok":true,"status":"failed"}',
    '{"ok":false,"status":"unknown"}',
    '{"ok":true,"status":"interrupted"}',
  ]) {
    const response = await postLocal(BASE, body);
    assert.equal(response.status, 400, body);
  }
  assert.equal(existsSync(out), false);
  assert.deepEqual(listEvents(dir), []);

  const valid = [
    { ok: true },
    { ok: false },
    { ok: true, status: "passed" },
    { ok: false, status: "failed" },
    { ok: null, status: "unknown" },
    { ok: null, status: "interrupted" },
  ];
  for (const [index, value] of valid.entries()) {
    const response = await postLocal(BASE, JSON.stringify({ taskId: String(index), ...value }));
    assert.equal(response.status, 202);
  }
  assert.deepEqual(
    listEvents(dir).map(({ ok, status, taskId }) => ({ ok, status, taskId })),
    valid.map(({ ok, status }, index) => ({ ok, status: status ?? null, taskId: String(index) })),
  );
});

test("webhook receiver: 收件箱写入失败返回 503，恢复后接受重放", { timeout: 15_000 }, async (t) => {
  const { BASE, dir } = await startReceiver(t);
  const blocked = join(dir, ".agent-inbox");
  writeFileSync(blocked, "a file prevents creating the queue directory");
  const body = '{"taskId":"retry","ok":false,"status":"failed"}';
  const failed = await postLocal(BASE, body);
  assert.equal(failed.status, 503);
  assert.deepEqual(listEvents(dir), []);

  rmSync(blocked);
  const retried = await postLocal(BASE, body);
  assert.equal(retried.status, 202);
  assert.deepEqual(
    listEvents(dir).map(({ taskId }) => taskId),
    ["retry"],
  );
});

test("webhook receiver: 投影失败时仍接受已入队的事件", { timeout: 15_000 }, async (t) => {
  const { BASE, dir } = await startReceiver(t);
  const round = join(dir, ".gstack", "issue-round");
  mkdirSync(round, { recursive: true });
  writeFileSync(join(round, "round-state.json"), "{");
  const response = await postLocal(BASE, '{"taskId":"replay","ok":true,"status":"passed"}');
  assert.equal(response.status, 202);
  assert.deepEqual(
    listEvents(dir).map(({ taskId }) => taskId),
    ["replay"],
  );
});

test("webhook receiver: 缺少密钥时拒绝启动", async () => {
  const env = { ...process.env };
  delete env.GITHUB_WEBHOOK_SECRET;
  const child = spawn(process.execPath, [RECEIVER, "--port", "8798"], { env, stdio: ["ignore", "pipe", "pipe"] });
  const code = await new Promise((r) => child.on("exit", r));
  assert.equal(code, 1, "无 GITHUB_WEBHOOK_SECRET 必须退出 1，不允许无签名校验地暴露公网");
});
