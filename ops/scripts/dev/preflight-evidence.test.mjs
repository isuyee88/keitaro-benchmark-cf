import test from "node:test";
import assert from "node:assert/strict";
import { LOCAL_CHECKS, validReceipt, localStatusPasses, mergeGatePasses } from "./preflight-evidence.mjs";
const head = "a".repeat(40);
const tree = "b".repeat(40);
const receipt = () => ({ version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0, ms: 10 })) });
const status = () => ({ sha: head, statuses: [{ context: "local/preflight", state: "success" }] });
const pr = () => ({
  state: "MERGED",
  mergeCommit: { oid: "c".repeat(40) },
  baseRefName: "main",
  headRefOid: head,
  statusCheckRollup: ["verify", "drift", "preview-e2e"].map((name) => ({
    name,
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-11-08T00:00:00Z",
  })),
});
test("receipt accepts only complete checks for the exact commit and tree", () => {
  assert.equal(validReceipt(receipt(), head, tree), true);
  assert.equal(validReceipt(receipt(), "d".repeat(40), tree), false);
  assert.equal(validReceipt(receipt(), head, "d".repeat(40)), false);
  assert.equal(validReceipt(null, head, tree), false);
  for (const name of LOCAL_CHECKS) {
    const missing = receipt();
    missing.checks = missing.checks.filter((check) => check.name !== name);
    assert.equal(validReceipt(missing, head, tree), false);
  }
  const failed = receipt();
  failed.checks[0].status = 1;
  assert.equal(validReceipt(failed, head, tree), false);
});
test("remote status must match the PR SHA and latest local context must be successful", () => {
  assert.equal(localStatusPasses(status(), head), true);
  assert.equal(localStatusPasses(status(), "d".repeat(40)), false);
  assert.equal(localStatusPasses({ sha: head, statuses: [] }, head), false);
  assert.equal(localStatusPasses(null, head), false);
  const failed = status();
  failed.statuses.unshift({ context: "local/preflight", state: "failure" });
  assert.equal(localStatusPasses(failed, head), false);
  const other = status();
  other.statuses[0].context = "other";
  assert.equal(localStatusPasses(other, head), false);
});
test("release accepts only a merged main PR with local and cloud gates for the associated commit", () => {
  const sha = "c".repeat(40);
  assert.equal(mergeGatePasses(pr(), sha, status()), true);
  assert.equal(mergeGatePasses(pr(), head, status()), false);
  assert.equal(mergeGatePasses({ ...pr(), state: "OPEN" }, sha, status()), false);
  assert.equal(mergeGatePasses({ ...pr(), baseRefName: "other" }, sha, status()), false);
  assert.equal(mergeGatePasses(pr(), sha, { sha: head, statuses: [] }), false);
  for (const name of ["verify", "drift", "preview-e2e"]) {
    const missing = pr();
    missing.statusCheckRollup = missing.statusCheckRollup.filter((check) => check.name !== name);
    assert.equal(mergeGatePasses(missing, sha, status()), false);
    for (const conclusion of ["FAILURE", "SKIPPED", "CANCELLED"]) {
      const failed = pr();
      failed.statusCheckRollup.find((check) => check.name === name).conclusion = conclusion;
      assert.equal(mergeGatePasses(failed, sha, status()), false);
    }
  }
});
test("newer failing cloud checks override old successful runs", () => {
  const failed = pr();
  failed.statusCheckRollup.push({
    name: "preview-e2e",
    status: "COMPLETED",
    conclusion: "FAILURE",
    startedAt: "2026-11-08T01:00:00Z",
  });
  assert.equal(mergeGatePasses(failed, "c".repeat(40), status()), false);
});

test("queued or running cloud reruns block release despite an older success", () => {
  for (const name of ["verify", "drift", "preview-e2e"]) {
    for (const state of ["QUEUED", "IN_PROGRESS"]) {
      const pending = pr();
      pending.statusCheckRollup.push({ name, status: state, conclusion: null, startedAt: null });
      assert.equal(mergeGatePasses(pending, "c".repeat(40), status()), false);
    }
  }
});
