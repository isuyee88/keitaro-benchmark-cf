// acceptance-harness.test.mjs —— #314 fault-injection：业务效果后失败只能只读续验、
// 变更只执行一次、陈旧证据拒绝、失败报告不可变、不落凭据/签名 URL。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  buildCheckpoint,
  canResume,
  identityFingerprint,
  planResume,
  readCheckpoint,
  writeCheckpoint,
  writeFailedReport,
} from "./acceptance-harness.mjs";

const H = "a".repeat(64);
const identity = {
  head: "43ea26678bb21ae6e0809a8d3d8094cf7fd313d0",
  tree: "b".repeat(40),
  scriptHash: H,
  resourceHashes: { "wrangler.jsonc": H, migrations: H },
  artifactHash: H,
};
const dir = () => mkdtempSync(join(tmpdir(), "acceptance-harness-"));

function checkpoint(overrides = {}) {
  return buildCheckpoint({
    identity,
    runId: "run-1",
    phase: "business-effects",
    entityIds: ["offer-7"],
    clickIds: ["click-1"],
    completedAssertions: ["offer-save", "click-deliver", "conversion-postback"],
    ...overrides,
  });
}

test("failure after business effects permits only a read continuation", () => {
  const plan = planResume(checkpoint(), identity);
  assert.equal(plan.ok, true);
  assert.equal(plan.mutations, false, "must never replay mutations");
  assert.equal(plan.retryReadsOnly, true);
  assert.equal(plan.resumeFrom, "business-effects");
});

test("unchanged checks are not repeated on resume", () => {
  const plan = planResume(checkpoint(), identity);
  assert.deepEqual(plan.skipAssertions, ["offer-save", "click-deliver", "conversion-postback"]);
  assert.deepEqual(plan.entityIds, ["offer-7"]);
});

test("mutations execute once: a persisted checkpoint resumes read-only", () => {
  const root = dir();
  const cp = checkpoint();
  writeCheckpoint(root, cp);
  const loaded = readCheckpoint(root);
  assert.deepEqual(loaded, cp);
  const plan = planResume(loaded, identity);
  assert.equal(plan.ok, true);
  assert.equal(plan.mutations, false);
});

test("changed source/scripts/bindings/artifacts reject resume", () => {
  const cp = checkpoint();
  for (const changed of [
    { ...identity, head: "c".repeat(40) },
    { ...identity, scriptHash: "d".repeat(64) },
    { ...identity, artifactHash: "e".repeat(64) },
    { ...identity, resourceHashes: { ...identity.resourceHashes, migrations: "f".repeat(64) } },
  ]) {
    assert.equal(canResume(cp, changed).ok, false);
  }
});

test("malformed or incomplete evidence fails closed", () => {
  assert.equal(canResume(null, identity).ok, false);
  assert.equal(canResume({ version: 1 }, identity).ok, false);
  assert.equal(canResume({ ...checkpoint(), phase: "complete" }, identity).ok, false);
  assert.equal(canResume({ ...checkpoint(), completedAssertions: [] }, identity).ok, false);
});

test("identity fingerprint is stable and order-insensitive for resource hashes", () => {
  const swapped = { ...identity, resourceHashes: { migrations: H, "wrangler.jsonc": H } };
  assert.equal(identityFingerprint(identity), identityFingerprint(swapped));
});

test("failed reports remain failed and cannot be overwritten as success", () => {
  const root = dir();
  writeFailedReport(root, { status: "failed", transportCode: "ECONNRESET", phase: "read-only-verify" });
  assert.throws(() => writeFailedReport(root, { status: "success" }), /immutable/);
  const stored = JSON.parse(readFileSync(join(root, "acceptance-failed.json"), "utf8"));
  assert.equal(stored.status, "failed");
  assert.equal(stored.transportCode, "ECONNRESET");
});

test("no token or signed URL can be persisted", () => {
  assert.throws(
    () =>
      buildCheckpoint({
        identity,
        runId: "run-x",
        phase: "business-effects",
        completedAssertions: ["a"],
        entityIds: ["gho_abcdefghijklmnopqrstuvwxyz0123456789"],
      }),
    /credential or signed URL/,
  );
  assert.throws(
    () =>
      buildCheckpoint({
        identity,
        runId: "run-x",
        phase: "business-effects",
        completedAssertions: ["a"],
        clickIds: ["/c?token=abc"],
      }),
    /credential or signed URL/,
  );
  const root = dir();
  assert.throws(
    () => writeFailedReport(root, { status: "failed", url: "https://x/e?signature=abc" }),
    /credential or signed URL/,
  );
});
