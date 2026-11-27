import test from "node:test";
import assert from "node:assert/strict";
import {
  recoveryFixture,
  businessFixture,
  uuid,
  bindFixtureStageReport,
} from "./local-reader-floor-recovery.fixtures.mjs";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  openSync,
  closeSync,
  fsyncSync,
  linkSync,
  unlinkSync,
  mkdirSync,
  symlinkSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { digest, durableJson, durableExclusive } from "./local-upload-confirmation-evidence.mjs";
import { createAcceptedReaderFloor } from "./local-reader-floor.mjs";
import { executeReaderFloorRecovery } from "./local-reader-floor-recovery-adapter.mjs";

const recovery = await import("./local-reader-floor-recovery.mjs").catch(() => ({}));
const RELEASE = "e517e6f1-b89e-4125-8595-64067be7d82c";

test("recovery accepts only the reviewed release and exact --yes syntax", () => {
  assert.deepEqual(recovery.parseReaderFloorRecoveryArgs([RELEASE, "--yes"]), { releaseId: RELEASE });
  for (const args of [
    [],
    [RELEASE],
    [RELEASE, "--yes", "--force"],
    [RELEASE, "--yes", "--yes"],
    ["11111111-1111-4111-8111-111111111111", "--yes"],
    ["../escape", "--yes"],
  ])
    assert.throws(() => recovery.parseReaderFloorRecoveryArgs(args));
});

test("original bypass provenance is independently recomputed from Git, artifact bytes and smoke", (t) => {
  const f = recoveryFixture(t);
  recovery.validateRecoveryContext(f.context, f.original, f.gitRead);
  recovery.verifyArtifactBytes(f.original.records["do-lifecycle-artifact.json"], f.artifactDirectory);
  recovery.validateRecoverySnapshot(f.before, f.context, f.original);
});

test("normal deploy smoke archive omits the output digest added by the text parser", (t) => {
  const f = recoveryFixture(t);
  const { outputSha256, ...smoke } = f.original.records["verification.json"];
  assert.match(outputSha256, /^[a-f0-9]{64}$/);
  f.write(join(f.common, "local-releases", RELEASE, "verification.json"), JSON.stringify(smoke));
  const original = recovery.readRecoveryOriginal(f.common);
  const context = { ...f.context, originalFiles: original.files };
  assert.doesNotThrow(() => recovery.validateRecoveryContext(context, original, f.gitRead));
  for (const wrongSmoke of [
    { ...smoke, outputSha256: "0".repeat(64) },
    { ...smoke, status: "failed" },
  ]) {
    assert.throws(() =>
      recovery.validateRecoveryContext(
        context,
        {
          ...original,
          records: { ...original.records, "verification.json": wrongSmoke },
        },
        f.gitRead,
      ),
    );
  }
  assert.throws(() =>
    recovery.validateRecoveryContext(
      context,
      {
        ...original,
        verificationOutput: original.verificationOutput.replace("passed=4", "passed=3"),
      },
      f.gitRead,
    ),
  );
});

test("recovery rejects unrelated stage scripts and stages for another report or artifact", (t) => {
  const f = recoveryFixture(t);
  for (const mutate of [
    (c) => {
      c.toolProof.stage.check.path = "ops/scripts/dev/other-stage.mjs";
      c.toolProof.stage.check.sha256 = digest(f.gitRead(["show", `${c.tool.sha}:ops/scripts/dev/other-stage.mjs`]));
    },
    (c) => (c.businessSha256 = "9".repeat(64)),
    (c) => (c.toolProof.stage.business.checks[0].businessSha256 = "9".repeat(64)),
    (c) => (c.toolProof.stage.business.checks[0].artifactSha256 = "9".repeat(64)),
    (c) => (c.toolProof.stage.business.checks[1].configurationSha256 = "invalid"),
    (c) => (c.toolProof.stage.business.checks[1].schema = "0.0.0"),
    (c) => (c.toolProof.stage.business.checks[2].flights = 1),
    (c) => (c.toolProof.stage.business.checks[2].workerVersion = uuid(99)),
    (c) => (c.toolProof.stage.business.checks = [{ name: "unrelated", status: 0 }]),
  ]) {
    const c = structuredClone(f.context);
    mutate(c);
    c.toolArchive.business = JSON.stringify(c.toolProof.stage.business);
    c.toolProof.stage.business.evidenceSha256 = digest(c.toolArchive.business);
    assert.throws(() => recovery.validateRecoveryContext(c, f.original, f.gitRead), /recovery_tool_stage/);
  }
});

test("identity, PR tree, source, manifest and configuration substitutions are rejected", (t) => {
  const f = recoveryFixture(t);
  for (const mutate of [
    (c) => (c.installed.sha = "0".repeat(40)),
    (c) => (c.originalProof.trees.head = "0".repeat(40)),
    (c) => (c.originalPreflight.checks[0].status = 1),
    (c) => (c.originalPreflight = null),
    (c) => (c.toolArchive = { business: "{}" }),
    (c) => (c.toolProof.evidenceMode = "bypass"),
    (c) => c.authorityFiles.pop(),
    (c) => (c.sourceInputs[0].sha256 = "0".repeat(64)),
    (c) => (c.source.protocol.reader = 1),
    (c) => (c.artifactSha256 = "0".repeat(64)),
    (c) => (c.originalFiles[0].sha256 = "0".repeat(64)),
  ]) {
    const context = structuredClone(f.context);
    mutate(context);
    assert.throws(() => recovery.validateRecoveryContext(context, f.original, f.gitRead));
  }
  f.write(f.artifactDirectory + "/worker/wrangler.json", "{}");
  assert.throws(() =>
    recovery.verifyArtifactBytes(f.original.records["do-lifecycle-artifact.json"], f.artifactDirectory),
  );
});

test("same-version new deployment, split traffic, ETag, bindings, protocol, drift and capture all fail", (t) => {
  const f = recoveryFixture(t);
  for (const mutate of [
    (s) => (s.remote.deploymentId = uuid(9)),
    (s) => (s.remote.codeProvenance = { source: "secret-successor" }),
    (s) =>
      (s.deployment.versions = [
        { version_id: s.remote.versionId, percentage: 50 },
        { version_id: uuid(9), percentage: 50 },
      ]),
    (s) => (s.version.resources.script.etag = "different"),
    (s) => (s.version.resources.bindings[1].namespace_id = "0".repeat(32)),
    (s) => (s.health.landingDeliveryProtocol.reader = 1),
    (s) => s.migrationRows.push({ name: "unapproved.sql" }),
    (s) => (s.captureRows[0].revoked_at = null),
    (s) => (s.captureRows[1].worker_version_id = uuid(9)),
    (s) => (s.captureRows[1].evidence = "success"),
    (s) => s.captureRows.push({ ...s.captureRows[1], id: uuid(9) }),
  ]) {
    const snapshot = structuredClone(f.before);
    mutate(snapshot);
    assert.throws(() => recovery.validateRecoverySnapshot(snapshot, f.context, f.original));
  }
});

test("business assertions parse subid, installed version, persistence, attribution, ASN and cache", (t) => {
  const f = recoveryFixture(t),
    b = businessFixture(f.context, f.gitRead);
  const options = {
    context: f.context,
    gitRead: f.gitRead,
    readObservationBytes: b.readObservationBytes,
  };
  assert.equal(recovery.validateRecoveryBusiness(b.report, options), true);
  for (const mutate of [
    () => (b.report.mocked = true),
    () => (b.report.collectorFiles = []),
    () => (b.report.incomplete = ["asn-hit"]),
    () => (b.observations["click-0.json"].response.headers.location = "https://example.com/?subid=wrong"),
    () => (b.observations["click-query.json"].response.body.rows[0].context.workerVersion = uuid(99)),
    () => (b.observations["click-query.json"].response.body.rows[0].context.d1From += "extra"),
    () => (b.observations["click-query.json"].response.body.rows[0].requestContext.ip_reason = []),
    () => (b.observations["conversion-query.json"].response.body.rows[0].offerId = "wrong"),
  ]) {
    const report = structuredClone(b.report),
      observations = structuredClone(b.observations);
    mutate();
    b.seal();
    assert.throws(() => recovery.validateRecoveryBusiness(b.report, options));
    Object.assign(b.report, report);
    Object.assign(b.observations, observations);
  }
  b.report.files[0].sha256 = "0".repeat(64);
  assert.throws(() => recovery.validateRecoveryBusiness(b.report, options));
});

test("ASN positive raw must be the same persisted installed click, not a substituted query row", (t) => {
  const f = recoveryFixture(t),
    b = businessFixture(f.context, f.gitRead);
  const original = b.report.observations.asn.file;
  b.observations["asn-query.json"] = structuredClone(b.observations[original]);
  b.observations["asn-query.json"].response.body.rows[0].context.workerVersion = uuid(99);
  b.report.observations.asn.file = "asn-query.json";
  b.report.checks.find((c) => c.name === "asn-hit").evidence.push("asn-query.json");
  b.seal();
  assert.throws(() =>
    recovery.validateRecoveryBusiness(b.report, {
      context: f.context,
      gitRead: f.gitRead,
      readObservationBytes: b.readObservationBytes,
    }),
  );
});

test("business success labels, health-only, fixture and mock records cannot establish authority", () => {
  for (const input of [
    {},
    { status: "all-passed", passed: 4 },
    { kind: "development-tooling", mocked: false, remoteBindings: true },
    { kind: "installed-reader-floor-business", mocked: true },
    { kind: "installed-reader-floor-business", checks: [{ name: "health", status: 0 }] },
  ])
    assert.throws(() => recovery.validateRecoveryBusiness(input, {}));
});

function completeFixture(t) {
  const f = recoveryFixture(t),
    b = businessFixture(f.context, f.gitRead);
  f.businessBytes = b.seal();
  f.context.businessSha256 = digest(f.businessBytes);
  bindFixtureStageReport(f);
  for (const file of b.report.files) f.write(join(f.businessDirectory, file.path), b.readObservationBytes(file.path));
  f.reader = createAcceptedReaderFloor({
    common: f.common,
    gitRead: f.gitRead,
    sourceProtocol: () => f.context.source,
    readJson: (path) => JSON.parse(readFileSync(path, "utf8")),
  });
  f.readerInput = [
    { baseSha: f.context.installed.sha, baseTree: f.context.installed.tree },
    f.before.remote,
    f.context.source,
  ];
  return { ...f, b };
}
test("bypass stays rejected until full independent proof is durable; no history is rewritten", (t) => {
  const f = completeFixture(t),
    original = readFileSync(join(f.common, "local-releases", RELEASE, "release.json"));
  assert.throws(() => f.reader(...f.readerInput));
  const verified = recovery.publishVerifiedInstalledFloor(f);
  assert.equal(verified.kind, "verified-installed-floor");
  assert.equal(f.reader(...f.readerInput), verified.evidenceSha256);
  assert.equal(f.reader.leaf(...f.readerInput).kind, "verified-installed-floor");
  assert.deepEqual(readFileSync(join(f.common, "local-releases", RELEASE, "release.json")), original);
  for (const patch of [
    { deploymentId: uuid(90) },
    { versionId: uuid(91), codeProvenance: { source: "secret-successor" } },
    { deploymentId: uuid(90), codeProvenance: { source: "local" } },
  ])
    assert.throws(() => f.reader(f.readerInput[0], { ...f.before.remote, ...patch }, f.context.source));
});

test("complete recovery is idempotent after all sources and remote observations are revalidated", async (t) => {
  const f = completeFixture(t),
    events = [];
  const io = {
    common: f.common,
    gitRead: f.gitRead,
    acquireLock: async () => events.push("lock"),
    releaseLock: async () => events.push("unlock"),
    prepare: async () => f,
    snapshot: async () => f.before,
    publish: async (input) => {
      events.push("publish");
      return recovery.publishVerifiedInstalledFloor(input);
    },
  };
  const first = await executeReaderFloorRecovery({ releaseId: RELEASE }, io);
  const second = await executeReaderFloorRecovery({ releaseId: RELEASE }, io);
  assert.equal(first.outcome, "verified");
  assert.equal(second.outcome, "already-verified");
  assert.equal(first.evidenceSha256, second.evidenceSha256);
  assert.deepEqual(events, ["lock", "publish", "unlock", "lock", "unlock"]);
});

test("sealed proof, archived bytes, artifact and index tamper all invalidate the reader", (t) => {
  const f = completeFixture(t);
  recovery.publishVerifiedInstalledFloor(f);
  const { directory, index } = recovery.recoveryPaths(f.common);
  for (const path of [
    index,
    join(directory, "proof.json"),
    join(directory, "business/report.json"),
    join(directory, "business/click-0.json"),
    join(directory, "artifact/worker/wrangler.json"),
    join(f.common, "local-releases", RELEASE, "upload-result.json"),
  ]) {
    const before = readFileSync(path);
    writeFileSync(path, "{}");
    assert.throws(() => f.reader(...f.readerInput));
    writeFileSync(path, before);
  }
  for (const path of [
    join(f.common, "local-release-evidence", f.context.originalProof.pr.headRefOid, "preflight.json"),
    ...["stage.json", "business.json", "preflight.json"].map((n) =>
      join(f.common, "local-release-evidence", f.context.toolProof.pr.headRefOid, n),
    ),
  ]) {
    const bytes = readFileSync(path);
    writeFileSync(path, "{}");
    assert.throws(() => f.reader(...f.readerInput));
    writeFileSync(path, bytes);
  }
  const proofPath = join(directory, "proof.json"),
    good = readFileSync(proofPath),
    goodIndex = readFileSync(index);
  for (const mutate of [
    (p) => (p.context.businessSha256 = "0".repeat(64)),
    (p) => (p.context.toolProof.pr.mergeCommit.oid = "0".repeat(40)),
    (p) => p.context.sourceInputs.pop(),
    (p) => (p.after.version.resources.script.etag = "changed"),
  ]) {
    const proof = JSON.parse(good);
    mutate(proof);
    writeFileSync(proofPath, JSON.stringify(proof));
    writeFileSync(index, JSON.stringify({ ...JSON.parse(goodIndex), proofSha256: digest(readFileSync(proofPath)) }));
    assert.throws(() => f.reader(...f.readerInput));
  }
  writeFileSync(proofPath, good);
  writeFileSync(index, goodIndex);
  unlinkSync(index);
  assert.throws(() => f.reader(...f.readerInput));
});

test("disk/fsync failure or final-index failure leaves no usable authority and cannot be overwritten", (t) => {
  for (const fail of ["write", "fsync", "index"]) {
    const f = completeFixture(t),
      paths = recovery.recoveryPaths(f.common);
    const writeBytes = (path, bytes) =>
      durableExclusive(path, bytes, {
        openSync,
        closeSync,
        writeFileSync,
        fsyncSync,
        linkSync,
        unlinkSync,
        ...(fail === "write"
          ? {
              writeFileSync: () => {
                throw Error("disk");
              },
            }
          : {}),
        ...(fail === "fsync"
          ? {
              fsyncSync: () => {
                throw Error("fsync");
              },
            }
          : {}),
      });
    const writeJson = (path, value) => {
      if (fail === "index" && path === paths.index) throw Error("index");
      durableJson(path, value);
    };
    assert.throws(() => recovery.publishVerifiedInstalledFloor({ ...f, writeBytes, writeJson }));
    assert.equal(existsSync(paths.index), false);
    assert.throws(() => f.reader(...f.readerInput));
    assert.throws(() => recovery.publishVerifiedInstalledFloor(f), /partial_or_conflicting/);
  }
});

test("junctions cannot substitute original archive, artifact or sealed recovery", (t) => {
  const f = completeFixture(t),
    link = join(f.common, "artifact-alias");
  symlinkSync(f.artifactDirectory, link, "junction");
  assert.throws(() => recovery.publishVerifiedInstalledFloor({ ...f, artifactDirectory: link }));
  const directory = recovery.recoveryPaths(f.common).directory;
  mkdirSync(dirname(directory), { recursive: true });
  symlinkSync(f.artifactDirectory, directory, "junction");
  assert.throws(() => recovery.publishVerifiedInstalledFloor(f));
});

test("Landing rejects fabricated browser/CTA, missing real events, wrong scope, capture and range", (t) => {
  const f = recoveryFixture(t);
  for (const mutate of [
    (b) => (b.report.observations.landing.mode = "historical-authority"),
    (b) => (b.observations["landing-browser.json"].clickedCtaUrl = "https://p.isuyee.com/cta/cta1.forged.sig"),
    (b) => (b.observations["landing-entry.json"].response.body = "<html>No CTA</html>"),
    (b) => (b.observations["landing-cta.json"].response.headers.location += "&extra=1"),
    (b) => (b.observations["landing-cta.json"].response.headers.location += "&cost=0"),
    (b) =>
      (b.observations["landing-cta.json"].response.headers.location = b.observations[
        "landing-cta.json"
      ].response.headers.location.replace("cost=0", "cost=1")),
    (b) => (b.observations["landing-scope.json"].response.body.row.landing_offer_mode = "paired"),
    (b) =>
      (b.observations["landing-capture.json"].response.body.result[0].results[0].revoked_at = "2026-11-27T03:00:00Z"),
    (b) => (b.observations["landing-report.json"].response.body.summary.metrics.lpClicks.value = 0),
    (b) => (b.observations["landing-report.json"].response.body.summary.capture.evidence = "deployment:other"),
    (b) => b.observations["landing-events.json"].response.body.data.pop(),
    (b) => (b.observations["landing-events.json"].response.body.data[1].captureGeneration = "business:other"),
    (b) => (b.observations["landing-events.json"].request.body = "SELECT 1"),
    (b) => (b.observations["landing-clickQuery.json"].response.body.rows[0].landingId = "99"),
    (b) => (b.observations["landing-postback.json"].response.body.meta.clickId = uuid(99)),
    (b) => (b.observations["landing-conversionQuery.json"].response.body.rows[0].sourceId = "99"),
  ]) {
    const b = businessFixture(f.context, f.gitRead);
    mutate(b);
    b.seal();
    assert.throws(() =>
      recovery.validateRecoveryBusiness(b.report, { ...f, readObservationBytes: b.readObservationBytes }),
    );
  }
});
