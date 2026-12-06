import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ackEvent, appendEvent, inboxPaths, listEvents, prune, unackedEvents, waitForEvent } from "./agent-inbox.mjs";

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
