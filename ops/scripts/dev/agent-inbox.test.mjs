import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  ackEvent,
  appendEvent,
  inboxPaths,
  listEvents,
  planReconcileEvents,
  prune,
  unackedEvents,
  waitForEvent,
} from "./agent-inbox.mjs";

function tempRoot() {
  return mkdtempSync(join(tmpdir(), "agent-inbox-"));
}

test("append/list/ack：原子落盘、顺序稳定、ack 后不再返回", () => {
  const root = tempRoot();
  const first = appendEvent({ kind: "verify", ok: false, summary: "tsc failed" }, root);
  const second = appendEvent({ kind: "ci", ok: true, pr: 42 }, root);
  assert.equal(listEvents(root).length, 2);
  assert.deepEqual(
    listEvents(root).map((event) => event.id),
    [first, second],
  );
  assert.equal(unackedEvents(root).length, 2);
  ackEvent(first, root);
  assert.deepEqual(
    unackedEvents(root).map((event) => event.id),
    [second],
  );
});

test("wait：超时返回 null，有事件返回第一条未 ack", async () => {
  const root = tempRoot();
  const idle = await waitForEvent({ root, timeoutMs: 30, pollMs: 10 });
  assert.equal(idle, null);
  const id = appendEvent({ kind: "tests", ok: true }, root);
  const event = await waitForEvent({ root, timeoutMs: 500, pollMs: 10 });
  assert.equal(event.id, id);
  assert.equal(event.kind, "tests");
});

test("并发 append：20 条事件不互相覆盖", () => {
  const root = tempRoot();
  const ids = new Set();
  for (let i = 0; i < 20; i += 1) ids.add(appendEvent({ kind: "test", index: i }, root));
  assert.equal(ids.size, 20);
  assert.equal(listEvents(root).length, 20);
});

test("append：id 含冒号等非法文件名字符时仍可落盘且 id 不变", () => {
  const root = tempRoot();
  const id = "reconcile:run:47669498371:success";
  assert.equal(appendEvent({ id, kind: "ci", ok: true }, root), id);
  const events = listEvents(root);
  assert.equal(events.length, 1);
  assert.equal(events[0].id, id);
  assert.equal(unackedEvents(root)[0].id, id);
});

test("损坏文件被跳过，不影响其他事件", () => {
  const root = tempRoot();
  const paths = inboxPaths(root);
  appendEvent({ kind: "ok" }, root);
  writeFileSync(join(paths.queue, "9999999999999-broken.json"), "{not json", "utf8");
  assert.equal(listEvents(root).length, 1);
});

test("prune：删除超过保留期的队列文件", () => {
  const root = tempRoot();
  const paths = inboxPaths(root);
  appendEvent({ kind: "keep" }, root);
  writeFileSync(join(paths.queue, "0000000000001-old.json"), JSON.stringify({ id: "old" }), "utf8");
  const result = prune(root, 30);
  assert.equal(result.removed, 1);
  assert.equal(existsSync(join(paths.queue, "0000000000001-old.json")), false);
  assert.equal(readdirSync(paths.queue).length, 1);
});

test("planReconcileEvents：只补窗口内已完成事件，id 稳定可去重", () => {
  const now = Date.parse("2026-12-06T16:00:00Z");
  const runs = [
    {
      databaseId: 1,
      name: "ci",
      status: "completed",
      conclusion: "success",
      headSha: "aaa",
      headBranch: "main",
      updatedAt: "2026-12-06T15:50:00Z",
      url: "u1",
    },
    {
      databaseId: 2,
      name: "deploy",
      status: "completed",
      conclusion: "failure",
      headSha: "bbb",
      headBranch: "main",
      updatedAt: "2026-12-06T15:55:00Z",
      url: "u2",
    },
    { databaseId: 3, name: "ci", status: "in_progress", conclusion: null, updatedAt: "2026-12-06T15:59:00Z" },
    {
      databaseId: 4,
      name: "ci",
      status: "completed",
      conclusion: "success",
      headSha: "ccc",
      updatedAt: "2026-12-06T10:00:00Z",
    },
  ];
  const prs = [{ number: 42, mergedAt: "2026-12-06T15:40:00Z", headRefName: "feat/x", mergeCommit: { oid: "ddd" } }];
  const planned = planReconcileEvents({ runs, prs, sinceMs: now - 3_600_000, existingIds: new Set() });
  assert.deepEqual(
    planned.map((event) => event.id),
    ["reconcile:run:1:success", "reconcile:run:2:failure", "reconcile:pr:42"],
  );
  assert.equal(planned[1].kind, "deploy");
  assert.equal(planned[1].ok, false);
  assert.equal(planned[2].kind, "merge");

  const again = planReconcileEvents({
    runs,
    prs,
    sinceMs: now - 3_600_000,
    existingIds: new Set(planned.map((event) => event.id)),
  });
  assert.deepEqual(again, []);
});
