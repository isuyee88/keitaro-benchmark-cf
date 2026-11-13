import test from "node:test";
import assert from "node:assert/strict";
const local = await import("./local-deploy.mjs").catch(() => ({}));
const sha = "a".repeat(40),
  tree = "b".repeat(40);
const identity = {
  sha,
  tree,
  prNumber: 309,
  releaseId: "f7343320-4e60-4b18-9568-473f6e4c1990",
  message: `commit=${sha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/309 release=f7343320-4e60-4b18-9568-473f6e4c1990`,
};
function fixture({ fail, action = "rollback", rollbackAllowed = true } = {}) {
  const calls = [];
  const step =
    (name, result) =>
    async (...args) => {
      calls.push(name);
      if (fail === name) throw new Error(`${name} failed`);
      return typeof result === "function" ? result(...args) : result;
    };
  const io = {
    acquireLock: step("lock"),
    releaseLock: step("unlock"),
    assertPrerequisites: step("prerequisites"),
    assertMain: step("main"),
    snapshot: step("snapshot", { id: "previous", versions: [{ version_id: "old", percentage: 100 }] }),
    lifecycle: async (name) => {
      calls.push(name);
      if (fail === name) throw new Error(`${name} failed`);
      return name === "recover" ? { action } : name === "prepare" ? { rollbackAllowed } : undefined;
    },
    drift: step("drift"),
    migrate: step("migrate"),
    assertArtifact: step("artifact-check"),
    revoke: step("revoke"),
    upload: step("upload"),
    readRelease: step("release", {
      version_id: "new",
      deployment_id: "deployment",
      version_tag: `gh-${sha}`,
      version_message: identity.message,
    }),
    verifyStrict: step("verify"),
    register: step("register"),
    rollback: step("rollback"),
    confirmRollback: step("confirm-rollback"),
    writeRecord: step("record"),
  };
  return { calls, io };
}
test("local deployment preserves ordered guards and uploads exactly once", async () => {
  const f = fixture();
  assert.equal(typeof local.executeLocalDeploy, "function");
  const result = await local.executeLocalDeploy({ identity, proof: {} }, f.io);
  assert.equal(result.sha, sha);
  assert.equal(result.version_id, "new");
  assert.deepEqual(f.calls, [
    "lock",
    "prerequisites",
    "main",
    "snapshot",
    "prepare",
    "drift",
    "migrate",
    "artifact-check",
    "artifact",
    "revoke",
    "main",
    "before-upload",
    "upload",
    "after-upload",
    "release",
    "verify",
    "register",
    "record",
    "unlock",
  ]);
});
for (const fail of [
  "prerequisites",
  "main",
  "snapshot",
  "prepare",
  "drift",
  "migrate",
  "artifact-check",
  "artifact",
  "revoke",
  "before-upload",
]) {
  test(`failure at ${fail} prevents upload and releases lock`, async () => {
    const f = fixture({ fail });
    assert.equal(typeof local.executeLocalDeploy, "function");
    await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
    assert.ok(!f.calls.includes("upload"));
    assert.equal(f.calls.at(-1), "unlock");
  });
}
for (const fail of ["upload", "after-upload", "release", "verify", "register"]) {
  test(`failure at ${fail} reconciles before same-boundary rollback`, async () => {
    const f = fixture({ fail });
    assert.equal(typeof local.executeLocalDeploy, "function");
    await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
    assert.equal(f.calls.filter((c) => c === "upload").length, 1);
    assert.ok(f.calls.indexOf("recover") < f.calls.indexOf("before-rollback"));
    assert.ok(f.calls.indexOf("before-rollback") < f.calls.indexOf("rollback"));
    assert.equal(f.calls.at(-1), "unlock");
  });
}
for (const action of ["none", "manual", "forward"]) {
  test(`recovery ${action} never rolls back`, async () => {
    const f = fixture({ fail: "upload", action });
    assert.equal(typeof local.executeLocalDeploy, "function");
    await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
    assert.ok(!f.calls.includes("rollback"));
  });
}
test("bootstrap never rolls back even if a malformed recovery suggests rollback", async () => {
  const f = fixture({ fail: "upload", rollbackAllowed: false });
  assert.equal(typeof local.executeLocalDeploy, "function");
  await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
  assert.ok(!f.calls.includes("rollback"));
});
test("failed lock acquisition never unlocks another publisher's lock", async () => {
  const f = fixture({ fail: "lock" });
  assert.equal(typeof local.executeLocalDeploy, "function");
  await assert.rejects(local.executeLocalDeploy({ identity, proof: {} }, f.io));
  assert.deepEqual(f.calls, ["lock"]);
});
