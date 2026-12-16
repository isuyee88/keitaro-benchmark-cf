import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  readdirSync,
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
  linkSync,
  unlinkSync,
  lstatSync,
} from "node:fs";
import { join, relative, isAbsolute, resolve, dirname } from "node:path";
import {
  planDeliveryProtocol,
  parseReleaseProvenance,
  verifyDeliveryProtocolHealth,
  nonsecretResources,
} from "../ci/do-lifecycle.mjs";
import { activeDeployment, releaseFromCloudflare } from "../ci/release-record.mjs";
import { localReleaseGatePasses } from "./local-release-evidence.mjs";
import { verifyFixtureReleaseArchive } from "./fixture-stage-evidence.mjs";
import { BOT_PREVIEW_ARCHIVE, BOT_PREVIEW_MODE, verifyPreviewReleaseArchive } from "./remote-preview-stage.mjs";
import { assertReleaseVerification, parseVerificationOutput } from "./release-verification-profile.mjs";

export const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const HASH = /^[a-f0-9]{64}$/;
export const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
          .join(",")}}`
      : JSON.stringify(value);
export const digest = (value) => createHash("sha256").update(value).digest("hex");
export function assertNoSymlink(path) {
  let cursor = resolve(path);
  for (;;) {
    assert.ok(!lstatSync(cursor).isSymbolicLink(), "confirmation_symlink_path");
    const parent = dirname(cursor);
    if (parent === cursor) return;
    cursor = parent;
  }
}
export const readSafeBytes = (path) => {
  assertNoSymlink(path);
  return readFileSync(path);
};
export const readJson = (path) => JSON.parse(readSafeBytes(path).toString("utf8"));
const same = (actual, expected, label) => assert.equal(canonical(actual), canonical(expected), label);
export const ORIGINAL_FILES = Object.freeze([
  "delivery-protocol-plan.json",
  "do-lifecycle-artifact.json",
  "do-lifecycle-before.json",
  "do-lifecycle-plan.json",
  "do-lifecycle-recovery.json",
  "previous-deployment.json",
  "release.json",
  "upload-result.json",
]);
/** capture-register 失败的归档天然比 upload 失败多四件：流程已走过 verification（strict 冒烟）
 *  与 cloudflare-release 读取，才在 capture INSERT 处失败（runbook §121-127 明确该场景可续验，
 *  但本工具此前只认 upload 失败形状——2026-11-15 release 56e90c55 实测暴露）。 */
export const CAPTURE_FAIL_EXTRA_FILES = Object.freeze([
  "cloudflare-release.json",
  "do-lifecycle-after.json",
  "local-source-evidence.json",
  "verification.json",
  "verification-output.txt",
]);
export const CAPTURE_FAIL_FILES = Object.freeze([...ORIGINAL_FILES, ...CAPTURE_FAIL_EXTRA_FILES].sort());
/** post-upload 阶段失败（lifecycle-after-upload/capture-register 但已有 upload-result）：
 *   ORIGINAL 八件 + local-source-evidence（2026-11-17 release f46c0c02 实测）。 */
export const POST_UPLOAD_FILES = Object.freeze([...ORIGINAL_FILES, "local-source-evidence.json"].sort());
/** 部署后域对账证据（local-deploy upload 步骤写入 release 目录），属于允许的诊断附件，不计入形状比对。 */
const ALLOWED_DIAGNOSTIC_EXTRA = "domain-reconcile.json";
const FIXTURE_ARCHIVE = "fixture-stage-archive.json";
/** upload 步骤抛错（CLI 非零但工作流可能已切流）的归档形状：缺 upload-result.json，
 *  仍带 prepare 阶段写入的 local-source-evidence.json。2026-11-16 release 9aebbe6e 实测。 */
export const UPLOAD_THREW_FILES = Object.freeze(
  [
    "delivery-protocol-plan.json",
    "do-lifecycle-artifact.json",
    "do-lifecycle-before.json",
    "do-lifecycle-plan.json",
    "do-lifecycle-recovery.json",
    "local-source-evidence.json",
    "previous-deployment.json",
    "release.json",
  ].sort(),
);
export const AUTHORITY_MODULES = Object.freeze(
  [
    "local-upload-confirmation.mjs",
    "local-upload-confirmation-evidence.mjs",
    "local-upload-confirmation-adapter.mjs",
    "local-reader-floor.mjs",
    "recover-rollback.mjs",
    "cloudflare-readonly.mjs",
    "local-release-evidence.mjs",
    "preflight-evidence.mjs",
    "prod-verify.mjs",
    "prod-smoke.mjs",
    "release-verification-profile.mjs",
  ]
    .map((n) => "ops/scripts/dev/" + n)
    .concat([
      "ops/run.mjs",
      "ops/scripts/ci/do-lifecycle.mjs",
      "ops/scripts/ci/release-record.mjs",
      "ops/scripts/ci/release-evidence.mjs",
      "ops/scripts/ci/progression-capture-release.mjs",
    ]),
);
export const authorityModulesForStages = (...stages) => [
  ...AUTHORITY_MODULES,
  ...(stages.some((s) => s?.mode === "local-fixture+remote-contract")
    ? ["ops/scripts/dev/fixture-stage-evidence.mjs", "ops/scripts/dev/local-fixture.mjs"]
    : []),
  ...(stages.some((s) => s?.mode === BOT_PREVIEW_MODE) ? ["ops/scripts/dev/remote-preview-stage.mjs"] : []),
];
export const TRACKER_CONFIRMATION_PATHS = Object.freeze(
  new Set([
    ...AUTHORITY_MODULES,
    "ops/scripts/dev/fixture-stage-evidence.mjs",
    "ops/scripts/dev/fixture-stage.test.mjs",
    "ops/scripts/dev/local-fixture.mjs",
    "ops/scripts/dev/local-fixture.test.mjs",
    ...AUTHORITY_MODULES.filter((p) => p.endsWith(".mjs")).map((p) => p.replace(/\.mjs$/, ".test.mjs")),
    "ops/scripts/dev/local-deploy.mjs",
    "ops/scripts/dev/local-deploy.test.mjs",
    "ops/runbook/local-release.md",
    "AGENTS.md",
    ".codex/.agents/skills/codex-lifecycle/SKILL.md",
    ".codex/agents/release-gate-auditor.toml",
    ".codex/.agents/skills/track-delivery/SKILL.md",
    ".github/pull_request_template.md",
    "docs/local-remote-development.md",
    "docs/module-delivery-plan.md",
    ...["archive", "release", "release-adapter.test", "confirm", "confirm.test", "readonly"].map(
      (n) => `ops/scripts/dev/landing-qa-${n}.mjs`,
    ),
  ]),
);

/** Publish only bytes already fsynced. A failed write/fsync never creates the authority path. */
export function durableExclusive(
  path,
  bytes,
  fs = { openSync, closeSync, writeFileSync, fsyncSync, linkSync, unlinkSync },
) {
  assertNoSymlink(dirname(path));
  const temp = `${path}.${randomUUID()}.tmp`,
    fd = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.linkSync(temp, path);
  // The final path already exists after linkSync. Temp cleanup cannot turn publication into failure.
  try {
    fs.unlinkSync(temp);
  } catch {
    /* Harmless orphan; ignored by the manifest reader. */
  }
}
export const durableJson = (path, value) => durableExclusive(path, JSON.stringify(value, null, 2) + "\n");

export function readOriginalArchive(common, releaseId) {
  assert.match(releaseId ?? "", UUID, "original_release_id");
  const directory = join(common, "local-releases", releaseId);
  assertNoSymlink(directory);
  // domain-reconcile.json 是部署后对账写入的诊断附件；任何失败形状都可能带它，比对前剔除（不参与哈希）。
  const names = readdirSync(directory)
    .filter((name) => name !== ALLOWED_DIAGNOSTIC_EXTRA)
    .sort();
  const stageArchives = [FIXTURE_ARCHIVE, BOT_PREVIEW_ARCHIVE].filter((name) => names.includes(name));
  assert.ok(stageArchives.length <= 1, "original_archive_ambiguous_stage");
  const present = names.filter((name) => !stageArchives.includes(name));
  // 三种合法失败形状：upload 阶段失败（八文件）、capture-register 阶段失败（多四件验证产物）、
  // upload 抛错但可能已切流（缺 upload-result.json，仍含 local-source-evidence.json）。
  const isUploadShape = canonical(present) === canonical([...ORIGINAL_FILES].sort());
  const isCaptureShape = canonical(present) === canonical([...CAPTURE_FAIL_FILES]);
  const isUploadThrewShape = canonical(present) === canonical(UPLOAD_THREW_FILES);
  const isPostUploadShape = canonical(present) === canonical(POST_UPLOAD_FILES);
  assert.ok(isUploadShape || isCaptureShape || isUploadThrewShape || isPostUploadShape, "original_archive_shape");
  const shape = isUploadShape
    ? "upload-failed"
    : isCaptureShape
      ? "capture-register-failed"
      : isUploadThrewShape
        ? "upload-threw"
        : "post-upload-failed";
  const originalNames = isUploadShape
    ? ORIGINAL_FILES
    : isCaptureShape
      ? CAPTURE_FAIL_FILES
      : isUploadThrewShape
        ? UPLOAD_THREW_FILES
        : POST_UPLOAD_FILES;
  // Stage archives are authority inputs and belong in the byte manifest.
  const manifestNames = stageArchives.length ? [...originalNames, ...stageArchives].sort() : originalNames;
  const files = manifestNames.map((path) => {
    const bytes = readSafeBytes(join(directory, path));
    return { path, sha256: digest(bytes), bytes: bytes.length };
  });
  // 非 JSON 产物（verification-output.txt 为 strict 冒烟文本日志）只进字节清单，不解析为记录。
  const records = Object.fromEntries(
    manifestNames.filter((path) => path.endsWith(".json")).map((path) => [path, readJson(join(directory, path))]),
  );
  assert.equal(records["release.json"].releaseId, releaseId, "original_archive_release_id");
  return { files, records, shape };
}

/** Only the known completed-upload/failed-after-upload boundary is eligible. */
export function validateOriginalUpload({
  common,
  original,
  historicalProof,
  source,
  previousSource,
  floorEvidenceSha256,
  gitRead,
}) {
  const r = original.records,
    release = r["release.json"],
    plan = r["do-lifecycle-plan.json"],
    protocol = r["delivery-protocol-plan.json"],
    artifact = r["do-lifecycle-artifact.json"],
    before = r["do-lifecycle-before.json"].remote;
  assert.ok(
    release.mode === "local" &&
      release.status === "failure" &&
      release.evidenceMode !== "bypass" &&
      release.uploadAttempted === true &&
      // 三种可续验边界：lifecycle-after-upload（上传确认中断）、capture-register（capture INSERT
      // 前后结果不明）、upload（wrangler 抛错但可能已切流，归档缺 upload-result.json）。
      (release.failedStep === "lifecycle-after-upload" ||
        release.failedStep === "capture-register" ||
        (release.failedStep === "upload" && !r["upload-result.json"])) &&
      release.errorCode === "LOCAL_RELEASE_STEP_FAILED" &&
      release.recovery?.action === "manual",
    "original_failure_boundary",
  );
  const recoveryFile = r["do-lifecycle-recovery.json"];
  if (r["upload-result.json"]) {
    assert.ok(
      r["upload-result.json"].completed === true && HASH.test(r["upload-result.json"].outputSha256),
      "original_upload_acknowledgement",
    );
    same(release.recovery, recoveryFile, "original_recovery_bytes");
  } else {
    // upload 抛错边界：wrangler 未返回，故没有 upload-result.json。
    // 必须有观察到的 current 才能续验（历史事故归档的 release.recovery 可能已被 manual 回退覆盖，故从
    // recovery 文件读取同一事实，不接受任何未观察到的值）。
    assert.ok(
      recoveryFile?.current &&
        UUID.test(recoveryFile.current.versionId ?? "") &&
        UUID.test(recoveryFile.current.deploymentId ?? ""),
      "original_recovery_observation",
    );
    if (release.recovery?.current)
      same(release.recovery.current, recoveryFile.current, "original_recovery_observation_consistency");
  }
  assert.ok(
    plan.schemaVersion === 1 &&
      plan.mode === "ordinary" &&
      plan.rollbackAllowed === true &&
      plan.candidateMigrationTag === plan.previousMigrationTag &&
      plan.lifecycleFingerprint === plan.baseLifecycleFingerprint &&
      HASH.test(plan.lifecycleFingerprint),
    "original_lifecycle_boundary",
  );
  for (const value of [plan, protocol, artifact])
    assert.ok(
      value.schemaVersion === 1 && value.candidateSha === release.sha && value.candidateTree === release.tree,
      "original_candidate_identity",
    );
  assert.ok(
    historicalProof.kind === "historical-merged" &&
      historicalProof.mergeSha === release.sha &&
      historicalProof.number === release.prNumber &&
      historicalProof.trees.merge === release.tree,
    "original_merged_pr",
  );
  assert.ok(
    localReleaseGatePasses({ ...historicalProof, mainSha: historicalProof.mergeSha }, release.sha),
    "original_stage_receipts",
  );
  if (historicalProof.stage.mode === "local-fixture+remote-contract") {
    assert.equal(typeof gitRead, "function", "original_fixture_git_reader");
    verifyFixtureReleaseArchive(historicalProof.stage, r[FIXTURE_ARCHIVE], (args) => gitRead(args, false));
    if (r["local-source-evidence.json"])
      same(r["local-source-evidence.json"].stage, historicalProof.stage, "original_fixture_stage");
  } else assert.ok(!r[FIXTURE_ARCHIVE], "unexpected_fixture_archive");
  if (historicalProof.stage.mode === BOT_PREVIEW_MODE) {
    assert.ok(typeof gitRead === "function" && typeof common === "string", "original_preview_git_reader");
    verifyPreviewReleaseArchive(
      historicalProof.stage,
      r[BOT_PREVIEW_ARCHIVE],
      join(common, "local-release-evidence"),
      (args) => gitRead(args, false),
    );
    if (r["local-source-evidence.json"])
      same(r["local-source-evidence.json"].stage, historicalProof.stage, "original_preview_stage");
  } else assert.ok(!r[BOT_PREVIEW_ARCHIVE], "unexpected_preview_archive");
  same(protocol.source, source, "original_source_protocol");
  same(protocol.previousSource, previousSource, "original_previous_source");
  same(
    planDeliveryProtocol(protocol.previous, protocol.candidate),
    plan.deliveryProtocol,
    "original_protocol_transition",
  );
  same(source.protocol, protocol.candidate, "original_candidate_protocol");
  same(previousSource.protocol, protocol.previous, "original_previous_protocol");
  assert.ok(
    HASH.test(floorEvidenceSha256) && floorEvidenceSha256 === protocol.floorEvidenceSha256,
    "original_accepted_reader_floor",
  );
  assert.ok(
    plan.previousVersionId === before.versionId &&
      plan.previousDeploymentId === before.deploymentId &&
      plan.previousMigrationTag === before.migrationTag &&
      protocol.previousVersionId === before.versionId &&
      protocol.previousDeploymentId === before.deploymentId,
    "original_previous_identity",
  );
  const prior = activeDeployment(r["previous-deployment.json"]);
  assert.ok(
    prior.id === before.deploymentId && prior.versions[0].version_id === before.versionId,
    "original_previous_snapshot",
  );
  assert.ok(
    artifact.lifecycleFingerprint === plan.lifecycleFingerprint &&
      Array.isArray(artifact.files) &&
      artifact.files.length > 0,
    "original_artifact_shape",
  );
  const paths = new Set();
  for (const file of artifact.files) {
    assert.ok(
      typeof file.path === "string" &&
        !/[\\:]/.test(file.path) &&
        !file.path.startsWith("/") &&
        file.path.split("/").every((p) => p && p !== "." && p !== "..") &&
        !paths.has(file.path) &&
        HASH.test(file.sha256) &&
        Number.isSafeInteger(file.bytes) &&
        file.bytes >= 0,
      "original_artifact_file",
    );
    paths.add(file.path);
  }
  assert.ok(
    paths.has(artifact.deployConfigPath) &&
      digest(canonical(artifact.files)) === artifact.artifactSha256 &&
      artifact.artifactSha256 === historicalProof.stage.build.artifactSha256,
    "original_stage_artifact",
  );
  same(artifact.deliveryProtocol, source.protocol, "original_artifact_protocol");
  const remote = release.recovery?.current ?? recoveryFile?.current,
    provenance = parseReleaseProvenance(remote?.versionTag, remote?.versionMessage);
  assert.ok(
    provenance?.source === "local" &&
      provenance.sha === release.sha &&
      provenance.releaseId === release.releaseId &&
      provenance.prNumber === release.prNumber &&
      UUID.test(remote.versionId) &&
      UUID.test(remote.deploymentId) &&
      remote.accountId === plan.accountId &&
      remote.workerName === plan.workerName &&
      remote.migrationTag === plan.candidateMigrationTag,
    "original_uploaded_identity",
  );
  return {
    installed: { sha: release.sha, tree: release.tree, prNumber: release.prNumber, releaseId: release.releaseId },
    expectedRemote: remote,
    previousRemote: before,
    source,
    previousSource,
    artifactSha256: artifact.artifactSha256,
    stageHead: historicalProof.pr.headRefOid,
    stageScriptSha256: historicalProof.stage.check.sha256,
    floorEvidenceSha256,
  };
}

export function assertConfirmationSnapshot(snapshot, context) {
  same(snapshot.remote, context.expectedRemote, "confirmation_remote_drift");
  const actual = releaseFromCloudflare(snapshot.deployment, snapshot.version, {
    tag: context.expectedRemote.versionTag,
    message: context.expectedRemote.versionMessage,
  });
  assert.ok(
    actual.deployment_id === context.expectedRemote.deploymentId &&
      actual.version_id === context.expectedRemote.versionId,
    "confirmation_version_identity",
  );
  verifyDeliveryProtocolHealth(snapshot.health, actual.version_id, actual.version_tag, context.source.protocol);
  const candidate = nonsecretResources(snapshot.version),
    baseline = nonsecretResources(snapshot.baselineVersion);
  assert.equal(snapshot.baselineVersion.id, context.previousRemote.versionId, "confirmation_baseline_version");
  assert.equal(
    candidate.script_runtime.migration_tag,
    context.expectedRemote.migrationTag,
    "confirmation_migration_tag",
  );
  same(candidate.script_runtime, baseline.script_runtime, "confirmation_runtime_resources");
  same(candidate.bindings, baseline.bindings, "confirmation_binding_resources");
  const namespaces = candidate.bindings.filter((b) => b.type === "durable_object_namespace");
  assert.ok(
    namespaces.length > 0 &&
      namespaces.every(
        (b) => typeof b.namespace_id === "string" && b.namespace_id.length > 0 && typeof b.class_name === "string",
      ),
    "confirmation_namespace_identity",
  );
  return actual;
}

export function assertCaptureState(rows, context, phase) {
  assert.ok(Array.isArray(rows) && ["before", "after"].includes(phase), "confirmation_capture_rows");
  const previous = rows.filter((r) => r.id === context.previousRemote.deploymentId);
  assert.ok(
    previous.length === 1 &&
      previous[0].resource_role === "production" &&
      Number.isFinite(Date.parse(previous[0].revoked_at)),
    "confirmation_old_capture_not_revoked",
  );
  const active = rows.filter((r) => r.resource_role === "production" && r.revoked_at === null),
    candidate = rows.filter((r) => r.id === context.expectedRemote.deploymentId);
  if (phase === "before") assert.ok(active.length === 0 && candidate.length === 0, "confirmation_capture_not_closed");
  else {
    assert.ok(
      active.length === 1 && candidate.length === 1 && active[0] === candidate[0],
      "confirmation_capture_active_count",
    );
    const row = candidate[0],
      remote = context.expectedRemote;
    assert.ok(
      row.worker_version_id === remote.versionId &&
        row.worker_version_tag === remote.versionTag &&
        row.release_message === remote.versionMessage &&
        row.evidence === `deployment:${remote.deploymentId}`,
      "confirmation_capture_identity",
    );
  }
  return rows;
}

export function strictVerificationProof(output) {
  try {
    return parseVerificationOutput(output);
  } catch (error) {
    throw new Error("confirmation_strict_output", { cause: error });
  }
}

export function readConfirmationEvents(directory) {
  assertNoSymlink(directory);
  const names = readdirSync(directory)
    .filter((n) => /^\d{4}-[a-z-]+\.json$/.test(n))
    .sort();
  let previous = null;
  return names.map((name, index) => {
    const event = readJson(join(directory, name));
    assert.ok(
      event.sequence === index &&
        name === `${String(index).padStart(4, "0")}-${event.type}.json` &&
        event.previousSha256 === previous,
      "confirmation_event_chain",
    );
    previous = digest(canonical(event));
    return event;
  });
}
export function appendConfirmationEvent(directory, type, data) {
  assert.match(type, /^[a-z]+(?:-[a-z]+)*$/, "confirmation_event_type");
  const events = readConfirmationEvents(directory),
    previous = events.at(-1);
  const event = { sequence: events.length, previousSha256: previous ? digest(canonical(previous)) : null, type, data };
  durableJson(join(directory, `${String(event.sequence).padStart(4, "0")}-${type}.json`), event);
  return event;
}

export function fileManifest(directory, names) {
  assertNoSymlink(directory);
  names ??= readdirSync(directory).filter((n) => !n.endsWith(".tmp") && !/^confirmation-\d{4}\.json$/.test(n));
  return [...names].sort().map((path) => {
    const inside = relative(directory, resolve(directory, path));
    assert.ok(
      inside && !inside.startsWith("..") && !isAbsolute(inside) && lstatSync(join(directory, inside)).isFile(),
      "confirmation_file_scope",
    );
    const bytes = readSafeBytes(join(directory, inside));
    return { path, sha256: digest(bytes), bytes: bytes.length };
  });
}

/** Read-only authority API. This never changes the failed release into an ordinary success. */
function validateConfirmedUpload(
  { common, releaseId, remote, source, sourceProtocol, acceptedReaderFloor, gitRead, seen = new Set() },
  index,
) {
  assert.ok(
    UUID.test(releaseId ?? "") &&
      typeof acceptedReaderFloor === "function" &&
      typeof sourceProtocol === "function" &&
      typeof gitRead === "function",
    "confirmation_reader_arguments",
  );
  const directory = join(common, "local-upload-confirmations", releaseId),
    context = readJson(join(directory, "context.json"));
  assert.match(index.confirmationFile ?? "", /^confirmation-\d{4}\.json$/, "confirmation_index_file");
  const bytes = readSafeBytes(join(directory, index.confirmationFile)),
    confirmation = JSON.parse(bytes);
  assert.ok(
    confirmation.kind === "confirmed-upload" &&
      confirmation.schemaVersion === 1 &&
      confirmation.releaseId === releaseId &&
      HASH.test(confirmation.contextSha256),
    "confirmation_record_kind",
  );
  assert.equal(digest(canonical(context)), confirmation.contextSha256, "confirmation_context_hash");
  assert.ok(
    index.kind === "confirmed-upload" &&
      index.schemaVersion === 1 &&
      index.releaseId === releaseId &&
      index.confirmationSha256 === digest(bytes),
    "confirmation_deployment_index",
  );
  assert.ok(
    Array.isArray(confirmation.files) &&
      confirmation.files.length > 5 &&
      new Set(confirmation.files.map((f) => f.path)).size === confirmation.files.length,
    "confirmation_manifest_shape",
  );
  same(
    fileManifest(
      directory,
      confirmation.files.map((f) => f.path),
    ),
    confirmation.files,
    "confirmation_manifest_bytes",
  );
  for (const required of [
    "context.json",
    "intent.json",
    "original-proof.json",
    "tool-proof.json",
    confirmation.snapshotFile,
    confirmation.captureFile,
    "strict-output.txt",
  ])
    assert.ok(
      confirmation.files.some((f) => f.path === required),
      "confirmation_manifest_required_file",
    );
  const original = readOriginalArchive(common, releaseId);
  same(original.files, context.originalFiles, "confirmation_original_archive_bytes");
  const historicalProof = readJson(join(directory, "original-proof.json")),
    toolProof = readJson(join(directory, "tool-proof.json"));
  assert.equal(digest(canonical(historicalProof)), context.originalProofSha256, "confirmation_original_proof_hash");
  assert.equal(digest(canonical(toolProof)), context.tool.proofSha256, "confirmation_tool_proof_hash");
  assert.ok(
    localReleaseGatePasses(toolProof, context.tool.sha) &&
      toolProof.trees.merge === context.tool.tree &&
      toolProof.number === context.tool.prNumber &&
      context.tool.sha !== context.installed.sha,
    "confirmation_tool_authority",
  );
  same(
    context.authorityFiles?.map((f) => f.path),
    authorityModulesForStages(historicalProof.stage, toolProof.stage),
    "confirmation_authority_modules",
  );
  for (const module of context.authorityFiles)
    assert.equal(
      digest(gitRead(["show", `${context.tool.sha}:${module.path}`], false)),
      module.sha256,
      "confirmation_authority_source_bytes",
    );
  const paths = gitRead(["diff", "--name-only", context.installed.sha, context.tool.sha])
    .split(/\r?\n/)
    .filter(Boolean);
  assert.ok(
    paths.length > 0 && paths.every((path) => TRACKER_CONFIRMATION_PATHS.has(path)),
    "confirmation_authority_ops_only",
  );
  const protocol = original.records["delivery-protocol-plan.json"],
    plan = original.records["do-lifecycle-plan.json"];
  const actualSource = sourceProtocol(context.installed.sha),
    previousSource = sourceProtocol(plan.baseSha);
  const floorEvidenceSha256 = acceptedReaderFloor(
    plan,
    original.records["do-lifecycle-before.json"].remote,
    previousSource,
    seen,
  );
  const validated = validateOriginalUpload({
    common,
    original,
    historicalProof,
    source: actualSource,
    previousSource,
    floorEvidenceSha256,
    gitRead,
  });
  for (const [key, value] of Object.entries(validated)) same(context[key], value, "confirmation_original_" + key);
  same(protocol.candidate, context.source.protocol, "confirmation_protocol");
  if (remote) same(remote, context.expectedRemote, "confirmation_current_remote");
  if (source) same(source, actualSource, "confirmation_reader_source");
  const allEvents = readConfirmationEvents(directory),
    count = Number(index.confirmationFile.match(/\d{4}/)[0]);
  assert.ok(count > 0 && allEvents.length >= count, "confirmation_sealed_journal_length");
  const events = allEvents.slice(0, count);
  for (const event of events)
    assert.ok(
      confirmation.files.some((f) => f.path === `${String(event.sequence).padStart(4, "0")}-${event.type}.json`),
      "confirmation_sealed_journal_file",
    );
  const passed = events.filter((e) => e.type === "strict-passed"),
    intents = events.filter((e) => e.type === "capture-intent"),
    starts = events.filter((e) => e.type === "strict-intent");
  assert.ok(
    passed.length === 1 &&
      intents.length === 1 &&
      starts.length === 1 &&
      starts[0].sequence < passed[0].sequence &&
      passed[0].sequence < intents[0].sequence,
    "confirmation_effect_history",
  );
  for (const event of [...passed, ...intents, ...starts])
    assert.equal(event.data.contextSha256, confirmation.contextSha256, "confirmation_effect_binding");
  const strict = strictVerificationProof(readFileSync(join(directory, "strict-output.txt"), "utf8"));
  if (strict.profile === "deployment-smoke") {
    const configText = gitRead(["show", `${context.installed.sha}:wrangler.jsonc`], false);
    assertReleaseVerification(strict, {
      expected: context.expectedRemote,
      previousVersionId: context.previousRemote.versionId,
      protocol: context.source.protocol,
      source: {
        sha: context.installed.sha,
        tree: context.installed.tree,
        stageHead: context.stageHead,
        stageScriptSha256: context.stageScriptSha256,
        artifactSha256: context.artifactSha256,
        configSha256: digest(configText),
      },
    });
    assert.equal(context.verificationProfile, "deployment-smoke", "confirmation_verification_profile");
  } else
    assert.ok(
      context.verificationProfile === undefined || context.verificationProfile === "strict-eight",
      "confirmation_verification_profile",
    );
  same(passed[0].data.proof, strict, "confirmation_strict_bytes");
  assert.equal(digest(canonical(intents[0])), confirmation.captureIntentSha256, "confirmation_capture_intent");
  for (const [type, file] of [
    ["snapshot", confirmation.snapshotFile],
    ["capture-after", confirmation.captureFile],
  ]) {
    const record = events.find((e) => e.type === type && e.data.file === file);
    assert.ok(
      record &&
        record.sequence > intents[0].sequence &&
        record.data.sha256 === digest(readFileSync(join(directory, file))),
      "confirmation_final_readback",
    );
  }
  assertConfirmationSnapshot(readJson(join(directory, confirmation.snapshotFile)), context);
  assertCaptureState(readJson(join(directory, confirmation.captureFile)), context, "after");
  const intent = readJson(join(directory, "intent.json"));
  assert.ok(
    intent.kind === "tracker-upload-confirmation-intent" &&
      intent.releaseId === releaseId &&
      intent.contextSha256 === confirmation.contextSha256,
    "confirmation_unique_intent",
  );
  return {
    kind: "confirmed-upload",
    context,
    confirmation,
    evidenceSha256: digest(canonical({ index, confirmation, context })),
  };
}

/** Validate every sealed byte before the exclusive authority index is published. */
export function assertConfirmationCandidate(input, index) {
  validateConfirmedUpload(input, index);
}

/** Public authority always requires the actual durable deployment index. */
export function readConfirmedUpload(input) {
  assert.match(input.releaseId ?? "", UUID, "confirmation_reader_arguments");
  const context = readJson(join(input.common, "local-upload-confirmations", input.releaseId, "context.json"));
  const index = readJson(
    join(input.common, "local-upload-confirmed-deployments", `${context.expectedRemote.deploymentId}.json`),
  );
  return validateConfirmedUpload(input, index);
}
