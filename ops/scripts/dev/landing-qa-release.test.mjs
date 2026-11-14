import assert from "node:assert/strict";
import { test } from "node:test";
import { executeQaRelease, qaRecoveryDecision, assertQaResourceScope } from "./landing-qa-release.mjs";

const identity = { sha: "a".repeat(40), tree: "b".repeat(40), releaseId: "c".repeat(32), message: "fixed-release" };
const before = {
  exists: true,
  migrationTag: "landing-qa-v1",
  namespaceId: "d".repeat(32),
  versionId: "old",
  deploymentId: "old-deploy",
  accepted: true,
};
const after = {
  exists: true,
  migrationTag: "landing-qa-v1",
  namespaceId: "d".repeat(32),
  versionId: "new",
  deploymentId: "new-deploy",
  versionTag: `gh-${identity.sha}`,
  versionMessage: identity.message,
};
function fixture(fail) {
  const calls = [];
  const io = {};
  for (const name of [
    "acquireLock",
    "prerequisites",
    "assertMain",
    "assertArtifact",
    "snapshot",
    "assertStable",
    "upload",
    "readRelease",
    "verify",
    "writeRecord",
    "reconcile",
    "rollback",
    "confirmRollback",
    "releaseLock",
  ]) {
    io[name] = async (...args) => {
      calls.push({ name, args });
      if (name === fail) throw new Error("injected private details");
      if (name === "snapshot") return before;
      if (name === "readRelease") return after;
      if (name === "reconcile") return { ...after };
    };
  }
  return { io, calls };
}

test("QA release serializes checks, uploads once and verifies actual deployed version", async () => {
  const f = fixture();
  const result = await executeQaRelease(identity, f.io);
  assert.equal(result.status, "success");
  assert.deepEqual(
    f.calls.map((x) => x.name),
    [
      "acquireLock",
      "prerequisites",
      "assertMain",
      "assertArtifact",
      "snapshot",
      "assertMain",
      "assertArtifact",
      "assertStable",
      "upload",
      "readRelease",
      "verify",
      "writeRecord",
      "releaseLock",
    ],
  );
});

for (const failure of ["prerequisites", "assertMain", "assertArtifact", "snapshot", "assertStable"]) {
  test(`QA ${failure} failure never uploads or performs recovery effects`, async () => {
    const f = fixture(failure);
    await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
    assert.equal(
      f.calls.some((x) => ["upload", "rollback", "reconcile"].includes(x.name)),
      false,
    );
    assert.equal(f.calls.at(-1).name, "releaseLock");
    const record = f.calls.find((x) => x.name === "writeRecord").args[0];
    assert.equal(record.failedStep, failure);
    assert.equal(JSON.stringify(record).includes("private details"), false);
  });
}

test("QA lock collision does not release another invocation's lock", async () => {
  const f = fixture("acquireLock");
  await assert.rejects(executeQaRelease(identity, f.io));
  assert.deepEqual(
    f.calls.map((x) => x.name),
    ["acquireLock"],
  );
});

test("nonzero upload is reconciled and never uploaded again", async () => {
  const f = fixture("upload");
  await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
  assert.equal(f.calls.filter((x) => x.name === "upload").length, 1);
  assert.ok(f.calls.some((x) => x.name === "reconcile"));
  assert.ok(f.calls.some((x) => x.name === "rollback"));
  assert.ok(f.calls.some((x) => x.name === "confirmRollback"));
});

test("initial DO publication never deletes resources or rolls back across creation", async () => {
  const f = fixture("verify");
  f.io.snapshot = async () => ({ exists: false });
  await assert.rejects(executeQaRelease(identity, f.io));
  assert.equal(
    f.calls.some((x) => x.name === "rollback"),
    false,
  );
  assert.equal(f.calls.find((x) => x.name === "writeRecord").args[0].recovery.action, "forward");
});

test("unknown remote state cannot authorize automatic rollback", async () => {
  const f = fixture("verify");
  f.io.reconcile = async () => {
    throw new Error("unknown");
  };
  await assert.rejects(executeQaRelease(identity, f.io));
  assert.equal(
    f.calls.some((x) => x.name === "rollback"),
    false,
  );
  assert.equal(f.calls.find((x) => x.name === "writeRecord").args[0].recovery.action, "manual");
});

test("recovery requires exact ownership, unchanged DO boundary and accepted baseline", () => {
  assert.equal(qaRecoveryDecision(before, before, identity).action, "none");
  assert.equal(qaRecoveryDecision(before, after, identity).action, "rollback");
  for (const current of [
    null,
    { ...after, versionMessage: "other" },
    { ...after, versionTag: "other" },
    { ...after, migrationTag: "v2" },
    { ...after, namespaceId: "e".repeat(32) },
  ]) {
    assert.equal(qaRecoveryDecision(before, current, identity).action, "manual");
  }
  assert.equal(qaRecoveryDecision({ ...before, accepted: false }, after, identity).action, "manual");
  assert.equal(qaRecoveryDecision({ exists: false }, after, identity).action, "forward");
  assert.equal(qaRecoveryDecision({ exists: false }, { exists: false }, identity).action, "none");
});

function resources() {
  return {
    zone: { id: "f".repeat(32), name: "isuyee.com", status: "active", account: { id: "a".repeat(32) } },
    domains: [],
    dns: [],
    serviceExists: false,
  };
}
test("QA first deployment requires owned active zone and vacant exact hostname", () => {
  assert.doesNotThrow(() => assertQaResourceScope(resources(), "a".repeat(32)));
  for (const change of [
    { domains: [{ hostname: "landing-qa.isuyee.com", service: "other" }] },
    { dns: [{ name: "landing-qa.isuyee.com" }] },
    { zone: { ...resources().zone, status: "pending" } },
    { zone: { ...resources().zone, account: { id: "b".repeat(32) } } },
  ]) {
    assert.throws(() => assertQaResourceScope({ ...resources(), ...change }, "a".repeat(32)));
  }
});
test("existing QA domain must belong to exactly the dedicated production service", () => {
  const current = {
    ...resources(),
    serviceExists: true,
    domains: [
      {
        hostname: "landing-qa.isuyee.com",
        service: "keitaro-landing-qa",
        environment: "production",
        zone_id: "f".repeat(32),
      },
    ],
  };
  assert.doesNotThrow(() => assertQaResourceScope(current, "a".repeat(32)));
  for (const domain of [
    { ...current.domains[0], service: "keitaro-benchmark-cf" },
    { ...current.domains[0], environment: "staging" },
    { ...current.domains[0], zone_id: "b".repeat(32) },
  ]) {
    assert.throws(() => assertQaResourceScope({ ...current, domains: [domain] }, "a".repeat(32)));
  }
  assert.throws(() =>
    assertQaResourceScope({ ...current, domains: [...current.domains, ...current.domains] }, "a".repeat(32)),
  );
});
