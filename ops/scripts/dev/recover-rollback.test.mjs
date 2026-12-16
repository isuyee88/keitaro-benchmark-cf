import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WORKER,
  assertRecoveryPreconditions,
  buildRestoration,
  deploymentHash,
  existingEvidenceIsSelfConsistent,
  buildRestorationIndex,
  markRecovered,
  recoverRollback,
} from "./recover-rollback.mjs";
import { canonical, digest } from "./local-upload-confirmation-evidence.mjs";

const sha = (c) => c.repeat(40),
  hash = (c) => c.repeat(64),
  UUID = "11111111-1111-4111-8111-111111111111",
  CANDIDATE = "22222222-2222-4222-8222-222222222222",
  PREV_VERSION = "33333333-3333-4333-8333-333333333333",
  PREV_DEPLOY = "44444444-4444-4444-8444-444444444444";

const accountId = "a".repeat(32);
const previous = {
  accountId,
  workerName: WORKER,
  migrationTag: "v3-click-context",
  versionId: PREV_VERSION,
  deploymentId: PREV_DEPLOY,
  versionTag: `gh-${sha("d")}`,
  versionMessage: `commit=${sha("d")} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/350 release=${UUID}`,
};
const fixture = () => ({
  release: {
    mode: "local",
    status: "failure",
    uploadAttempted: true,
    sha: sha("a"),
    tree: sha("b"),
    releaseId: UUID,
    prNumber: 351,
    recovery: { current: { versionId: CANDIDATE } },
  },
  plan: {
    schemaVersion: 1,
    mode: "ordinary",
    rollbackAllowed: true,
    candidateSha: sha("a"),
    candidateTree: sha("b"),
    accountId,
    workerName: WORKER,
    baseSha: sha("d"),
    baseTree: sha("e"),
    previousMigrationTag: "v3-click-context",
    candidateMigrationTag: "v3-click-context",
    lifecycleFingerprint: hash("1"),
    baseLifecycleFingerprint: hash("1"),
  },
  protocol: {
    schemaVersion: 1,
    candidateSha: sha("a"),
    candidateTree: sha("b"),
    previousVersionId: PREV_VERSION,
    previousDeploymentId: PREV_DEPLOY,
    previousVersionTag: previous.versionTag,
    floorEvidenceSha256: hash("f"),
    previous: { reader: 2, publisher: 1 },
    candidate: { reader: 2, publisher: 1 },
  },
  before: { remote: previous },
  remote: previous,
  recovery: {
    mode: "ordinary",
    rollbackAllowed: true,
    current: {
      accountId,
      workerName: WORKER,
      versionId: CANDIDATE,
      migrationTag: "v3-click-context",
      versionTag: `gh-${sha("a")}`,
      versionMessage: `commit=${sha("a")} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/351 release=${UUID}`,
    },
    previousVersionId: PREV_VERSION,
    previousMigrationTag: "v3-click-context",
    candidateMigrationTag: "v3-click-context",
    action: "manual",
    reason: "manual recovery",
  },
});

test("both manual recovery branches reject installed-only authority before modifying archives or indexes", async (t) => {
  for (const status of ["success", "failure"]) {
    const common = mkdtempSync(join(tmpdir(), "installed-floor-rollback-"));
    t.after(() => rmSync(common, { recursive: true, force: true }));
    const input = fixture();
    const remote = { ...previous, deploymentId: "55555555-5555-4555-8555-555555555555" };
    const release =
      status === "success"
        ? {
            ...input.release,
            status,
            version_id: remote.versionId,
            version_tag: remote.versionTag,
            version_message: remote.versionMessage,
          }
        : input.release;
    const directory = join(common, "local-releases", UUID);
    mkdirSync(directory, { recursive: true });
    const originals = {
      "release.json": release,
      "do-lifecycle-plan.json": input.plan,
      "delivery-protocol-plan.json": input.protocol,
      "do-lifecycle-before.json": input.before,
      "do-lifecycle-recovery.json": input.recovery,
    };
    const originalBytes = Object.fromEntries(
      Object.entries(originals).map(([name, value]) => [name, JSON.stringify(value)]),
    );
    for (const [name, bytes] of Object.entries(originalBytes)) writeFileSync(join(directory, name), bytes);
    const deployment = { id: remote.deploymentId, versions: [{ version_id: remote.versionId, percentage: 100 }] };
    const reader = () => input.protocol.floorEvidenceSha256;
    reader.leaf = () => ({ kind: "verified-installed-floor", successfulFloorSha256: hash("7") });
    await assert.rejects(
      () =>
        recoverRollback({
          releaseId: UUID,
          cwd: common,
          env: { CLOUDFLARE_API_TOKEN: "test-only", CLOUDFLARE_ACCOUNT_ID: accountId },
          log: () => {},
          releaseEvidence: () => ({}),
          readerFactory: () => reader,
          inspectRemote: async () => remote,
          fetchImpl: async () => ({
            status: 200,
            json: async () => ({
              status: "ok",
              environment: "prod",
              db: "reachable",
              version: "1.60.0",
              cloudflareVersion: { id: remote.versionId, tag: remote.versionTag },
              landingDeliveryProtocol: { reader: 2, publisher: 1 },
            }),
          }),
          invoke: (program, args) => {
            if (program !== "git") return { status: 0, stdout: JSON.stringify(deployment) };
            if (args[0] === "status") return { status: 0, stdout: "" };
            if (args[1] === "--git-common-dir") return { status: 0, stdout: common };
            if (args[0] === "show")
              return {
                status: 0,
                stdout: readFileSync(
                  new URL("../../../" + args[1].split(":").slice(1).join(":"), import.meta.url),
                  "utf8",
                ),
              };
            return { status: 0, stdout: sha("a") };
          },
        }),
      /installed.*floor/i,
    );
    for (const [name, bytes] of Object.entries(originalBytes))
      assert.equal(readFileSync(join(directory, name), "utf8"), bytes);
    assert.deepEqual(readdirSync(directory).sort(), Object.keys(originalBytes).sort());
    assert.equal(existsSync(join(common, "local-release-restorations")), false);
    assert.equal(existsSync(join(common, "local-release.lock")), false);
  }
});

test("accepts a failed upload restored to its recorded previous version", () => {
  const input = fixture();
  assert.deepEqual(assertRecoveryPreconditions(input), { previous });
});

test("rejects any remote state that is not the recorded rollback version", () => {
  for (const patch of [
    { versionId: "66666666-6666-4666-8666-666666666666" },
    { versionTag: `gh-${sha("9")}` },
    { versionMessage: "other" },
    { migrationTag: "v4" },
  ]) {
    const input = fixture();
    input.remote = { ...input.remote, ...patch };
    assert.throws(() => assertRecoveryPreconditions(input), /exact 回滚版本|跨 DO 边界/);
  }
});

test("accepts the new deployment a rollback creates for the same version", () => {
  const input = fixture();
  input.remote = { ...input.remote, deploymentId: "99999999-9999-4999-8999-999999999999" };
  assert.deepEqual(assertRecoveryPreconditions(input), { previous });
});

test("rejects archives that never authorised a rollback", () => {
  for (const mutate of [
    (i) => (i.release.status = "success"),
    (i) => (i.release.evidenceMode = "bypass"),
    (i) => (i.release.uploadAttempted = false),
    (i) => (i.plan.rollbackAllowed = false),
    (i) => (i.plan.candidateSha = sha("c")),
    (i) => (i.plan.candidateMigrationTag = "v4"),
    (i) => (i.protocol.floorEvidenceSha256 = "short"),
    (i) => (i.protocol.floorEvidenceSha256 = null),
    (i) => (i.protocol.previousVersionId = "77777777-7777-4777-8777-777777777777"),
    (i) => (i.recovery.candidateMigrationTag = "v4"),
    (i) => (i.recovery.current.versionMessage = `commit=${sha("a")} source=local pr=x release=${CANDIDATE}`),
  ]) {
    const input = fixture();
    mutate(input);
    assert.throws(() => assertRecoveryPreconditions(input));
  }
});

test("restoration carries exactly the fields the reader floor validates", () => {
  const input = fixture();
  const deployment = { id: PREV_DEPLOY, deployments: [{ versions: [{ version_id: PREV_VERSION }] }] };
  const healthEvidence = {
    status: "ok",
    versionId: PREV_VERSION,
    versionTag: previous.versionTag,
    landingDeliveryProtocol: { reader: 2, publisher: 1 },
  };
  const restoration = buildRestoration({
    releaseId: UUID,
    plan: input.plan,
    protocol: input.protocol,
    recovery: input.recovery,
    remote: previous,
    successfulFloorSha256: hash("7"),
    floorKind: "successful-release",
    deployment,
    healthEvidence,
  });
  assert.equal(restoration.schemaVersion, 1);
  assert.equal(restoration.releaseId, UUID);
  assert.deepEqual(restoration.restored, previous);
  assert.equal(restoration.floorSha, sha("d"));
  assert.equal(restoration.floorTree, sha("e"));
  assert.equal(restoration.successfulFloorSha256, hash("7"));
  assert.deepEqual(restoration.protocol, { reader: 2, publisher: 1 });
  assert.equal(restoration.floorKind, undefined, "successful-release leaves floorKind undefined");
  for (const key of ["lifecyclePlanSha256", "protocolPlanSha256", "recoverySha256", "deploymentSha256", "healthSha256"])
    assert.match(restoration[key], /^[a-f0-9]{64}$/, key);
  assert.equal(
    buildRestorationIndex(UUID, restoration).proofSha256,
    buildRestorationIndex(UUID, restoration).proofSha256,
  );
  assert.throws(() => buildRestoration({ ...restoration, successfulFloorSha256: "nope" }), /floor 哈希无效/);
});

test("confirmed-upload floors keep their kind", () => {
  const input = fixture();
  const restoration = buildRestoration({
    releaseId: UUID,
    plan: input.plan,
    protocol: input.protocol,
    recovery: input.recovery,
    remote: previous,
    successfulFloorSha256: hash("7"),
    floorKind: "confirmed-upload",
    deployment: {},
    healthEvidence: {},
  });
  assert.equal(restoration.floorKind, "confirmed-upload");
});

test("recovery decision keeps archived bytes and only labels the confirmed rollback", () => {
  const input = fixture();
  const { decision, releaseRecovery } = markRecovered(input.recovery);
  assert.equal(decision.action, "rollback");
  assert.equal(decision.reason, undefined);
  assert.equal(releaseRecovery.rollback, "confirmed");
  const { rollback, ...recorded } = releaseRecovery;
  assert.equal(rollback, "confirmed");
  assert.deepEqual(recorded, decision, "reader compares release.recovery minus rollback with the decision file");
});

test("hashes the activeDeployment view and only repairs self-inconsistent records", () => {
  const payload = {
    id: PREV_DEPLOY,
    created_on: "2026-11-15T09:22:54Z",
    source: "wrangler",
    versions: [{ version_id: PREV_VERSION, percentage: 100 }],
  };
  const healthEvidence = { status: "ok", versionId: PREV_VERSION };
  const honest = { deploymentSha256: deploymentHash(payload), healthSha256: digest(canonical(healthEvidence)) };
  assert.equal(
    existingEvidenceIsSelfConsistent({ restoration: honest, deploymentPayload: payload, healthEvidence }),
    true,
  );
  const rawPayloadHash = { ...honest, deploymentSha256: digest(canonical(payload)) };
  assert.equal(
    existingEvidenceIsSelfConsistent({ restoration: rawPayloadHash, deploymentPayload: payload, healthEvidence }),
    false,
    "raw wrangler payload hash is self-inconsistent with the reader view",
  );
  assert.equal(
    existingEvidenceIsSelfConsistent({ restoration: null, deploymentPayload: payload, healthEvidence }),
    false,
  );
});
