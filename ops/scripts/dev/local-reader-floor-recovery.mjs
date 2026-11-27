// #453 authority is deliberately limited to one installed release and deployment.
// This module performs pure/local verification. Remote collection lives in the read-only adapter.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, lstatSync } from "node:fs";
import { join, dirname } from "node:path";
import ts from "typescript";
import { deliveryProtocolSource, nonsecretResources, planDeliveryProtocol } from "../ci/do-lifecycle.mjs";
import { activeDeployment } from "../ci/release-record.mjs";
import {
  assertReleaseVerification,
  deploymentSmokeVerification,
  parseVerificationOutput,
} from "./release-verification-profile.mjs";
import { localReleaseGatePasses } from "./local-release-evidence.mjs";
import { validReceipt } from "./preflight-evidence.mjs";
import {
  canonical,
  digest,
  HASH,
  readJson,
  readSafeBytes,
  assertNoSymlink,
  durableExclusive,
  durableJson,
} from "./local-upload-confirmation-evidence.mjs";
import { validateRecoveryBusiness } from "./local-reader-floor-business-evidence.mjs";
import { LANDING_SCHEMA_FILES } from "./local-reader-floor-landing-evidence.mjs";
export { validateRecoveryBusiness };

export const APPROVED_FLOOR = Object.freeze({
  releaseId: "e517e6f1-b89e-4125-8595-64067be7d82c",
  sha: "3eaad254fd6957fae919115dfabd561494315144",
  tree: "f3de711b45981749b6870f9665f67b14888a60fd",
  prNumber: 585,
  accountId: "d1215a30b84b673ef0367010b0e78c10",
  workerName: "keitaro-benchmark-cf",
  deploymentId: "0f1e3d9e-ec98-4e2e-8fbe-02bf7dab7ecc",
  versionId: "08cf8f61-8845-44d9-a1cc-1bb5e7bb0fbc",
  migrationTag: "v4-global-unique",
});
export const BUSINESS_COLLECTOR = "ops/scripts/dev/reader-floor-business.mjs";
export const ORIGINAL_RECOVERY_FILES = Object.freeze([
  "cloudflare-release.json",
  "delivery-protocol-plan.json",
  "do-lifecycle-after.json",
  "do-lifecycle-artifact.json",
  "do-lifecycle-before.json",
  "do-lifecycle-plan.json",
  "local-source-evidence.json",
  "previous-deployment.json",
  "release.json",
  "upload-result.json",
  "verification.json",
  "verification-output.txt",
]);
export const RECOVERY_AUTHORITY_FILES = Object.freeze([
  "AGENTS.md",
  "ops/run.mjs",
  "ops/runbook/local-release.md",
  "ops/scripts/dev/local-reader-floor-recovery.mjs",
  "ops/scripts/dev/local-reader-floor-recovery-adapter.mjs",
  "ops/scripts/dev/local-reader-floor-business-evidence.mjs",
  BUSINESS_COLLECTOR,
  "ops/scripts/dev/local-reader-floor-asn-evidence.mjs",
  "ops/scripts/dev/local-reader-floor-landing-evidence.mjs",
  ...LANDING_SCHEMA_FILES,
  "ops/scripts/dev/reader-floor-asn-contract.mjs",
  "ops/scripts/dev/reader-floor-landing.mjs",
  "src/lib/crockford-base32.ts",
  "package-lock.json",
  "ops/scripts/dev/local-reader-floor.mjs",
  "ops/scripts/dev/local-deploy.mjs",
  "ops/scripts/dev/recover-rollback.mjs",
  "ops/scripts/dev/stage-verify.mjs",
  "ops/scripts/dev/reader-floor-stage.mjs",
  "ops/scripts/dev/local-upload-confirmation-evidence.mjs",
  "ops/scripts/dev/release-verification-profile.mjs",
  "ops/scripts/dev/local-release-evidence.mjs",
  "ops/scripts/dev/preflight-evidence.mjs",
  "ops/scripts/dev/fixture-stage-evidence.mjs",
  "ops/scripts/dev/local-fixture.mjs",
  "ops/scripts/dev/cloudflare-readonly.mjs",
  "ops/scripts/ci/do-lifecycle.mjs",
  "ops/scripts/ci/release-record.mjs",
  "ops/scripts/ci/release-evidence.mjs",
]);
const SHA = /^[a-f0-9]{40}$/;
export const same = (a, b, label) => assert.equal(canonical(a), canonical(b), label);
export function safeRelative(path) {
  assert.ok(
    typeof path === "string" && !/[\\:]/.test(path) && path.split("/").every((p) => p && p !== "." && p !== ".."),
    "recovery_relative_path",
  );
  return path;
}
export function parseReaderFloorRecoveryArgs(args) {
  if (canonical(args) !== canonical([APPROVED_FLOOR.releaseId, "--yes"]))
    throw Error("recovery_usage: verify-reader-floor <approved-release-uuid> --yes");
  return { releaseId: APPROVED_FLOOR.releaseId };
}
export function approvedRemote() {
  const a = APPROVED_FLOOR;
  return {
    accountId: a.accountId,
    workerName: a.workerName,
    migrationTag: a.migrationTag,
    versionId: a.versionId,
    deploymentId: a.deploymentId,
    versionTag: `gh-${a.sha}`,
    versionMessage: `commit=${a.sha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/${a.prNumber} release=${a.releaseId}`,
  };
}
export function fileEntry(path, bytes) {
  return { path, bytes: bytes.length, sha256: digest(bytes) };
}
export function manifestAt(directory, paths) {
  return paths.map((path) => {
    assert.ok(lstatSync(join(directory, safeRelative(path))).isFile(), "recovery_regular_file");
    return fileEntry(path, readSafeBytes(join(directory, path)));
  });
}
export function readRecoveryOriginal(common) {
  const directory = join(common, "local-releases", APPROVED_FLOOR.releaseId);
  const files = manifestAt(directory, ORIGINAL_RECOVERY_FILES);
  return {
    files,
    records: Object.fromEntries(
      ORIGINAL_RECOVERY_FILES.filter((n) => n.endsWith(".json")).map((n) => [n, readJson(join(directory, n))]),
    ),
    verificationOutput: readSafeBytes(join(directory, "verification-output.txt")).toString("utf8"),
  };
}
export function gitRecoverySource(gitRead, sha) {
  const configText = gitRead(["show", `${sha}:wrangler.jsonc`], false);
  const config = ts.parseConfigFileTextToJson("wrangler.jsonc", configText);
  assert.ok(!config.error && config.config, "recovery_source_config");
  return {
    configText,
    config: config.config,
    protocol: deliveryProtocolSource(
      gitRead(["show", `${sha}:shared/landing-delivery-release.ts`], false),
      gitRead(["show", `${sha}:src/routes/health.ts`], false),
      config.config,
    ),
  };
}
export function gitInputManifest(gitRead, sha, paths) {
  return paths.map((path) => fileEntry(path, Buffer.from(gitRead(["show", `${sha}:${path}`], false))));
}
export function installedInputPaths(gitRead) {
  const migrations = gitRead(["ls-tree", "-r", "--name-only", APPROVED_FLOOR.sha, "--", "migrations"])
    .split(/\r?\n/)
    .filter((p) => /^migrations\/[^/]+\.sql$/.test(p))
    .sort();
  assert.ok(migrations.length > 0, "recovery_source_migrations");
  return [
    "wrangler.jsonc",
    "package.json",
    "package-lock.json",
    "shared/landing-delivery-release.ts",
    "src/routes/health.ts",
    ...migrations,
  ];
}
export function validateMergedIdentity(proof, sha, tree, gitRead) {
  assert.ok(
    SHA.test(sha) &&
      SHA.test(tree) &&
      Number.isSafeInteger(proof?.number) &&
      proof.number > 0 &&
      proof.pr?.state === "MERGED" &&
      proof.pr.baseRefName === "main" &&
      proof.pr.mergeCommit?.oid === sha &&
      SHA.test(proof.pr.headRefOid) &&
      proof.trees?.head === tree &&
      proof.trees.merge === tree,
    "recovery_merged_pr",
  );
  assert.equal(gitRead(["rev-parse", `${sha}^{tree}`]), tree, "recovery_merge_git_tree");
  assert.equal(gitRead(["rev-parse", `${proof.pr.headRefOid}^{tree}`]), tree, "recovery_head_git_tree");
}
export function readRecoveryToolArchive(common, proof) {
  assert.ok(SHA.test(proof?.pr?.headRefOid), "recovery_tool_archive_head");
  const directory = join(common, "local-release-evidence", proof.pr.headRefOid);
  same(readJson(join(directory, "preflight.json")), proof.receipt, "recovery_tool_receipt_archive");
  same(readJson(join(directory, "stage.json")), proof.stage, "recovery_tool_stage_archive");
  return {
    business: readSafeBytes(join(directory, "business.json")).toString("utf8"),
    ...(proof.stage.mode === "local-fixture+remote-contract"
      ? { remote: readSafeBytes(join(directory, "remote-contract.json")).toString("utf8") }
      : {}),
  };
}
function validateReceiptArchives(common, context) {
  same(
    readJson(join(common, "local-release-evidence", context.originalProof.pr.headRefOid, "preflight.json")),
    context.originalPreflight,
    "recovery_original_receipt_archive",
  );
  same(readRecoveryToolArchive(common, context.toolProof), context.toolArchive, "recovery_tool_archive_bytes");
}
function validateToolArchive(context, gitRead, schema) {
  const stage = context.toolProof.stage,
    archive = context.toolArchive;
  assert.ok(stage.version === 1 && stage.mode === "local-remote", "recovery_tool_stage_mode");
  assert.equal(stage.check?.path, "ops/scripts/dev/reader-floor-stage.mjs", "recovery_tool_stage_path");
  assert.equal(typeof archive?.business, "string", "recovery_tool_business_archive");
  assert.equal(digest(archive.business), stage.business.evidenceSha256, "recovery_tool_business_hash");
  const business = JSON.parse(archive.business);
  for (const key of ["base", "environment", "sourceTree", "remoteBindings", "mocked", "checks"])
    same(business[key], stage.business[key], "recovery_tool_business_fields");
  assert.ok(HASH.test(context.businessSha256 ?? ""), "recovery_tool_stage_report_hash");
  assert.ok(HASH.test(business.checks?.[1]?.configurationSha256 ?? ""), "recovery_tool_stage_config_hash");
  same(
    business.checks,
    [
      {
        name: "installed-artifact-and-business-evidence",
        status: 0,
        artifactSha256: context.artifactSha256,
        businessSha256: context.businessSha256,
      },
      {
        name: "candidate-loopback-production-bindings",
        status: 0,
        configurationSha256: business.checks[1].configurationSha256,
        schema,
      },
      {
        name: "installed-click-and-conversion-readback",
        status: 0,
        flights: 2,
        workerVersion: APPROVED_FLOOR.versionId,
      },
    ],
    "recovery_tool_stage_checks",
  );
  assert.equal(
    digest(gitRead(["show", `${context.tool.sha}:${safeRelative(stage.check.path)}`], false)),
    stage.check.sha256,
    "recovery_tool_stage_script",
  );
}
export function validateRecoveryContext(context, original, gitRead) {
  const a = APPROVED_FLOOR,
    r = original.records,
    release = r["release.json"],
    artifact = r["do-lifecycle-artifact.json"],
    plan = r["do-lifecycle-plan.json"],
    protocol = r["delivery-protocol-plan.json"],
    smoke = r["verification.json"],
    historical = r["local-source-evidence.json"],
    installed = gitRecoverySource(gitRead, a.sha);
  same(context.originalFiles, original.files, "recovery_original_bytes");
  same(
    context.installed,
    { sha: a.sha, tree: a.tree, prNumber: a.prNumber, releaseId: a.releaseId },
    "recovery_installed_identity",
  );
  same(context.expectedRemote, approvedRemote(), "recovery_approved_tuple");
  assert.ok(
    release.mode === "local" &&
      release.status === "success" &&
      release.evidenceMode === "bypass" &&
      release.sha === a.sha &&
      release.tree === a.tree &&
      release.releaseId === a.releaseId &&
      release.prNumber === a.prNumber,
    "recovery_original_boundary",
  );
  const cloudflare = r["cloudflare-release.json"];
  for (const [key, value] of Object.entries({
    version_id: a.versionId,
    deployment_id: a.deploymentId,
    version_tag: context.expectedRemote.versionTag,
    version_message: context.expectedRemote.versionMessage,
  })) {
    assert.equal(release[key], value, "recovery_release_identity");
    assert.equal(cloudflare[key], value, "recovery_upload_identity");
  }
  same(r["do-lifecycle-after.json"], context.expectedRemote, "recovery_original_after");
  assert.ok(
    r["upload-result.json"]?.completed === true && HASH.test(r["upload-result.json"].outputSha256),
    "recovery_upload_acknowledgement",
  );
  validateMergedIdentity(context.originalProof, a.sha, a.tree, gitRead);
  assert.equal(context.originalProof.number, a.prNumber, "recovery_original_pr");
  same(context.originalProof.pr, historical.pr, "recovery_original_pr_archive");
  same(context.originalProof.trees, historical.trees, "recovery_original_tree_archive");
  // This approved release already has an exact original PR-head receipt. It is mandatory.
  assert.ok(
    validReceipt(context.originalPreflight, context.originalProof.pr.headRefOid, a.tree),
    "recovery_original_preflight",
  );
  const tool = context.tool;
  assert.ok(
    tool?.sha !== a.sha &&
      localReleaseGatePasses(context.toolProof, tool.sha) &&
      context.toolProof.number === tool.prNumber &&
      context.toolProof.trees.merge === tool.tree,
    "recovery_tool_authority",
  );
  validateMergedIdentity(context.toolProof, tool.sha, tool.tree, gitRead);
  validateToolArchive(context, gitRead, smoke.evidence?.snapshot?.health?.db);
  same(
    context.authorityFiles,
    gitInputManifest(gitRead, tool.sha, RECOVERY_AUTHORITY_FILES),
    "recovery_authority_source",
  );
  same(
    context.sourceInputs,
    gitInputManifest(gitRead, a.sha, installedInputPaths(gitRead)),
    "recovery_installed_source",
  );
  same(context.source, installed.protocol, "recovery_protocol_source");
  same(context.source.protocol, { reader: 2, publisher: 1 }, "recovery_fixed_protocol");
  // The tool checkout is separately identified; it cannot change this installed protocol contract.
  same(gitRecoverySource(gitRead, tool.sha).protocol.protocol, context.source.protocol, "recovery_tool_protocol");
  for (const record of [plan, protocol, artifact]) {
    assert.ok(
      record?.schemaVersion === 1 && record.candidateSha === a.sha && record.candidateTree === a.tree,
      "recovery_candidate_source",
    );
  }
  assert.ok(
    plan.mode === "ordinary" &&
      plan.rollbackAllowed === true &&
      plan.accountId === a.accountId &&
      plan.workerName === a.workerName &&
      plan.previousMigrationTag === a.migrationTag &&
      plan.candidateMigrationTag === a.migrationTag &&
      HASH.test(plan.lifecycleFingerprint) &&
      plan.lifecycleFingerprint === plan.baseLifecycleFingerprint &&
      artifact.lifecycleFingerprint === plan.lifecycleFingerprint,
    "recovery_lifecycle_boundary",
  );
  const config = installed.config;
  const fingerprint = digest(
    canonical({
      migrations: config.migrations,
      bindings: config.durable_objects,
      previewBindings: config.previews?.durable_objects,
    }),
  );
  assert.equal(plan.lifecycleFingerprint, fingerprint, "recovery_lifecycle_source");
  same(protocol.source, installed.protocol, "recovery_protocol_archive");
  same(protocol.previousSource, gitRecoverySource(gitRead, plan.baseSha).protocol, "recovery_previous_protocol_source");
  same(
    planDeliveryProtocol(protocol.previous, protocol.candidate),
    plan.deliveryProtocol,
    "recovery_protocol_transition",
  );
  same(protocol.candidate, installed.protocol.protocol, "recovery_protocol_candidate");
  same(artifact.deliveryProtocol, installed.protocol.protocol, "recovery_artifact_protocol");
  same(
    release.deliveryProtocol,
    {
      protocol: installed.protocol.protocol,
      planSha256: digest(canonical(protocol)),
      artifactSha256: artifact.artifactSha256,
    },
    "recovery_release_protocol",
  );
  const before = r["do-lifecycle-before.json"].remote;
  assert.ok(SHA.test(plan.baseSha) && SHA.test(plan.baseTree), "recovery_previous_source");
  assert.equal(gitRead(["rev-parse", `${plan.baseSha}^{tree}`]), plan.baseTree, "recovery_previous_git_tree");
  assert.equal(before.versionTag, `gh-${plan.baseSha}`, "recovery_previous_source_tag");
  same(protocol.previous, protocol.previousSource.protocol, "recovery_previous_protocol");
  for (const [key, field] of [
    ["previousVersionId", "versionId"],
    ["previousDeploymentId", "deploymentId"],
    ["previousVersionTag", "versionTag"],
  ]) {
    assert.equal(plan[key], before[field], "recovery_previous_lifecycle");
    assert.equal(protocol[key], before[field], "recovery_previous_protocol");
  }
  const previous = activeDeployment(r["previous-deployment.json"]);
  assert.equal(previous.id, before.deploymentId, "recovery_previous_deployment");
  assert.equal(previous.versions[0].version_id, before.versionId, "recovery_previous_version");
  assert.equal(smoke.profile, "deployment-smoke", "recovery_original_smoke_profile");
  // Normal deploy archives the raw record before rendering stdout. The parser adds
  // outputSha256; older confirmation archives may already carry that derived field.
  const { outputSha256: parsedOutputSha256, ...parsedSmoke } = parseVerificationOutput(original.verificationOutput);
  const { outputSha256: archivedOutputSha256, ...archivedSmoke } = smoke;
  same(parsedSmoke, archivedSmoke, "recovery_original_smoke_output");
  if (archivedOutputSha256 !== undefined)
    assert.equal(archivedOutputSha256, parsedOutputSha256, "recovery_original_smoke_output_hash");
  assertReleaseVerification(smoke, {
    expected: context.expectedRemote,
    previousVersionId: before.versionId,
    protocol: installed.protocol.protocol,
    source: {
      sha: a.sha,
      tree: a.tree,
      stageHead: historical.pr.headRefOid,
      stageScriptSha256: historical.stage.check.sha256,
      artifactSha256: artifact.artifactSha256,
      configSha256: digest(installed.configText),
    },
  });
  assert.equal(context.artifactSha256, artifact.artifactSha256, "recovery_artifact_digest");
  // The old bypass floor marker is provenance only. It is deliberately never accepted as a floor.
  return { installed, artifact, before, smoke };
}

export function verifyArtifactBytes(artifact, directory) {
  assert.ok(Array.isArray(artifact.files) && artifact.files.length > 0, "recovery_artifact_files");
  const paths = artifact.files.map((f) => safeRelative(f.path));
  assert.equal(new Set(paths).size, paths.length, "recovery_artifact_duplicate");
  const actual = [];
  const visit = (dir, prefix = "") => {
    assertNoSymlink(dir);
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = prefix + entry.name;
      assert.ok(!entry.isSymbolicLink(), "recovery_artifact_symlink");
      if (entry.isDirectory()) visit(join(dir, entry.name), path + "/");
      else {
        assert.ok(entry.isFile(), "recovery_artifact_regular");
        actual.push(fileEntry(path, readSafeBytes(join(dir, entry.name))));
      }
    }
  };
  visit(directory);
  same(actual, artifact.files, "recovery_artifact_bytes");
  assert.equal(digest(canonical(actual)), artifact.artifactSha256, "recovery_manifest_hash");
  assert.ok(paths.includes(artifact.deployConfigPath), "recovery_artifact_config_path");
  const built = readJson(join(directory, artifact.deployConfigPath));
  assert.ok(
    built.name === APPROVED_FLOOR.workerName && built.vars?.LANDING_DELIVERY_PUBLISHER === "1",
    "recovery_built_protocol",
  );
  assert.equal(
    digest(
      canonical({
        migrations: built.migrations,
        bindings: built.durable_objects,
        previewBindings: built.previews?.durable_objects,
      }),
    ),
    artifact.lifecycleFingerprint,
    "recovery_built_lifecycle",
  );
  return actual;
}

export function validateRecoverySnapshot(snapshot, context, original) {
  const { smoke, before, artifact, installed } = validateSnapshotInputs(context, original);
  same(snapshot.remote, context.expectedRemote, "recovery_remote_identity");
  same(
    nonsecretResources(snapshot.version),
    nonsecretResources(smoke.evidence.snapshot.version),
    "recovery_version_fingerprint",
  );
  // Same-version ETag is compared with the upload-time ETag, never with a local SHA-256.
  const verification = deploymentSmokeVerification({
    expected: context.expectedRemote,
    protocol: context.source.protocol,
    source: smoke.source,
    configText: installed,
    snapshot,
    previousVersionId: before.versionId,
  });
  assert.equal(verification.source.artifactSha256, artifact.artifactSha256, "recovery_smoke_artifact");
  const rows = snapshot.captureRows;
  assert.ok(
    Array.isArray(rows) && rows.length > 1 && new Set(rows.map((r) => r.id)).size === rows.length,
    "recovery_capture_rows",
  );
  const active = rows.filter((r) => r.resource_role === "production" && r.revoked_at === null);
  assert.equal(active.length, 1, "recovery_capture_unique");
  const row = active[0],
    remote = context.expectedRemote;
  assert.ok(
    row.id === remote.deploymentId &&
      row.worker_version_id === remote.versionId &&
      row.worker_version_tag === remote.versionTag &&
      row.release_message === remote.versionMessage &&
      row.evidence === `deployment:${remote.deploymentId}` &&
      Number.isFinite(Date.parse(row.verified_at)),
    "recovery_capture_identity",
  );
  const old = rows.find((r) => r.id === before.deploymentId);
  assert.ok(
    old?.resource_role === "production" &&
      Number.isFinite(Date.parse(old.revoked_at)) &&
      rows
        .filter((r) => r.resource_role === "production" && r.id !== row.id)
        .every((r) => Number.isFinite(Date.parse(r.revoked_at))),
    "recovery_capture_revoked",
  );
  const migrations = snapshot.migrationRows;
  assert.ok(
    Array.isArray(migrations) && migrations.length > 0 && migrations.every((r) => typeof r.name === "string"),
    "recovery_drift_rows",
  );
  assert.equal(new Set(migrations.map((r) => r.name)).size, migrations.length, "recovery_drift_duplicates");
  same(
    migrations.map((r) => r.name).sort(),
    context.sourceInputs
      .filter((f) => f.path.startsWith("migrations/"))
      .map((f) => f.path.slice(11))
      .sort(),
    "recovery_installed_migration_drift",
  );
  return verification;
}
function validateSnapshotInputs(context, original) {
  return {
    smoke: original.records["verification.json"],
    before: original.records["do-lifecycle-before.json"].remote,
    artifact: original.records["do-lifecycle-artifact.json"],
    installed: original.records["verification.json"].evidence.configText,
  };
}
export function stableRecoverySnapshot(s) {
  return {
    remote: s.remote,
    deployment: activeDeployment(s.deployment),
    version: { id: s.version.id, annotations: s.version.annotations, resources: nonsecretResources(s.version) },
    baselineVersion: { id: s.baselineVersion.id, resources: nonsecretResources(s.baselineVersion) },
    captureRows: [...s.captureRows].sort((a, b) => a.id.localeCompare(b.id)),
    migrationRows: [...s.migrationRows].sort((a, b) => a.name.localeCompare(b.name)),
    health: {
      status: s.health.status,
      environment: s.health.environment,
      db: s.health.db,
      cloudflareVersion: s.health.cloudflareVersion,
      landingDeliveryProtocol: s.health.landingDeliveryProtocol,
    },
  };
}
export function recoveryPaths(common) {
  const a = APPROVED_FLOOR;
  return {
    directory: join(common, "local-reader-floor-recoveries", a.releaseId, a.deploymentId),
    index: join(common, "local-reader-floor-verified-deployments", `${a.deploymentId}.json`),
  };
}
function validateSealedRecovery({ common, gitRead, remote, source }, index) {
  const { directory } = recoveryPaths(common);
  assert.ok(
    index?.schemaVersion === 1 &&
      index.kind === "verified-installed-floor" &&
      index.releaseId === APPROVED_FLOOR.releaseId &&
      index.deploymentId === APPROVED_FLOOR.deploymentId &&
      HASH.test(index.proofSha256),
    "recovery_index",
  );
  const bytes = readSafeBytes(join(directory, "proof.json"));
  assert.equal(digest(bytes), index.proofSha256, "recovery_proof_hash");
  const proof = JSON.parse(bytes),
    context = proof.context;
  assert.ok(proof.schemaVersion === 1 && proof.kind === "verified-installed-floor", "recovery_proof_kind");
  const original = readRecoveryOriginal(common);
  const { artifact } = validateRecoveryContext(context, original, gitRead);
  validateReceiptArchives(common, context);
  if (remote) same(remote, context.expectedRemote, "recovery_reader_exact_deployment");
  if (source) same(source, context.source, "recovery_reader_source");
  verifyArtifactBytes(artifact, join(directory, "artifact"));
  validateRecoverySnapshot(proof.before, context, original);
  validateRecoverySnapshot(proof.after, context, original);
  same(stableRecoverySnapshot(proof.before), stableRecoverySnapshot(proof.after), "recovery_remote_race");
  assert.ok(Array.isArray(proof.businessFiles) && proof.businessFiles.length > 1, "recovery_business_files");
  same(
    manifestAt(
      join(directory, "business"),
      proof.businessFiles.map((f) => f.path),
    ),
    proof.businessFiles,
    "recovery_business_bytes",
  );
  const business = readJson(join(directory, "business", "report.json"));
  assert.equal(
    digest(readSafeBytes(join(directory, "business/report.json"))),
    context.businessSha256,
    "recovery_business_report_hash",
  );
  validateRecoveryBusiness(business, {
    context,
    gitRead,
    readObservationBytes: (path) => readSafeBytes(join(directory, "business", safeRelative(path))),
  });
  same(
    proof.businessFiles,
    [fileEntry("report.json", readSafeBytes(join(directory, "business/report.json"))), ...business.files],
    "recovery_business_manifest",
  );
  return {
    kind: "verified-installed-floor",
    context,
    proof,
    evidenceSha256: digest(canonical({ index, proof })),
    originalDeploymentId: APPROVED_FLOOR.deploymentId,
  };
}
export function readVerifiedInstalledFloor(input) {
  return validateSealedRecovery(input, readJson(recoveryPaths(input.common).index));
}

/** No publication until all bytes and final remote observations can be read back and recomputed. */
export function publishVerifiedInstalledFloor({
  common,
  gitRead,
  context,
  original,
  before,
  after,
  artifactDirectory,
  businessDirectory,
  businessBytes,
  writeBytes = durableExclusive,
  writeJson = durableJson,
}) {
  const { directory, index: indexPath } = recoveryPaths(common);
  assert.ok(!existsSync(directory) && !existsSync(indexPath), "recovery_partial_or_conflicting_archive");
  const { artifact } = validateRecoveryContext(context, original, gitRead);
  validateReceiptArchives(common, context);
  verifyArtifactBytes(artifact, artifactDirectory);
  validateRecoverySnapshot(before, context, original);
  validateRecoverySnapshot(after, context, original);
  same(stableRecoverySnapshot(before), stableRecoverySnapshot(after), "recovery_remote_race");
  const business = JSON.parse(businessBytes);
  assert.equal(digest(businessBytes), context.businessSha256, "recovery_business_report_hash");
  validateRecoveryBusiness(business, {
    context,
    gitRead,
    readObservationBytes: (path) => readSafeBytes(join(businessDirectory, safeRelative(path))),
  });
  const parent = dirname(directory);
  mkdirSync(parent, { recursive: true });
  assertNoSymlink(parent);
  mkdirSync(directory);
  const copy = (relativePath, bytes) => {
    const path = join(directory, safeRelative(relativePath));
    mkdirSync(dirname(path), { recursive: true });
    writeBytes(path, bytes);
  };
  for (const f of artifact.files) copy("artifact/" + f.path, readSafeBytes(join(artifactDirectory, f.path)));
  copy("business/report.json", businessBytes);
  for (const f of business.files)
    copy("business/" + safeRelative(f.path), readSafeBytes(join(businessDirectory, f.path)));
  const proof = {
    schemaVersion: 1,
    kind: "verified-installed-floor",
    context,
    before,
    after,
    businessFiles: [fileEntry("report.json", businessBytes), ...business.files],
  };
  writeJson(join(directory, "proof.json"), proof);
  const index = {
    schemaVersion: 1,
    kind: "verified-installed-floor",
    releaseId: APPROVED_FLOOR.releaseId,
    deploymentId: APPROVED_FLOOR.deploymentId,
    proofSha256: digest(readSafeBytes(join(directory, "proof.json"))),
  };
  validateSealedRecovery({ common, gitRead }, index);
  mkdirSync(dirname(indexPath), { recursive: true });
  assertNoSymlink(dirname(indexPath));
  writeJson(indexPath, index);
  return readVerifiedInstalledFloor({ common, gitRead });
}
