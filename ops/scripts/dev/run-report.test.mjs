import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { listEvents } from "./agent-inbox.mjs";

const script = (name) => resolve(import.meta.dirname, name);

test("negative child exit records interruption without an assertion outcome", (t) => {
  const root = mkdtempSync(join(tmpdir(), "run-report-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "package.json"), "{}");
  writeFileSync(join(root, "probe.cjs"), "process.exit(-1);");
  const result = spawnSync(process.execPath, [script("run-report.mjs"), "--label", "work", "--cmd", "node probe.cjs"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.ok(result.status, result.stderr);
  assert.match(result.stdout, /status=interrupted/, result.stderr);
  const report = JSON.parse(readFileSync(join(root, ".run-reports.jsonl"), "utf8"));
  assert.equal(report.status, "interrupted");
  assert.equal(report.ok, null);
  assert.match(report.summary, /final summary unavailable/);
});

test("notify keeps the explicit interrupted status and task identity in the durable event", (t) => {
  const root = mkdtempSync(join(tmpdir(), "notify-round-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(
    process.execPath,
    [script("notify.mjs"), "--ok", "unknown", "--status", "interrupted", "--stage", "tests", "--task-id", "work"],
    { cwd: root, encoding: "utf8", env: { ...process.env, LOCAL_WEBHOOK_URL: "http://127.0.0.1:0/local" } },
  );
  assert.equal(result.status, 0, result.stderr);
  const [event] = listEvents(root);
  assert.equal(event.status, "interrupted");
  assert.equal(event.taskId, "work");
  assert.equal(event.ok, null);
});
