import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import {
  QA_ARTIFACT_FILES,
  QA_CHECK_PATH,
  qaArtifactSha256,
  qaToolchain,
  validQaStage,
  validateQaConfig,
} from "./landing-qa-evidence.mjs";
import { localStatusPasses, validReceipt } from "./preflight-evidence.mjs";
import { assertQaResourceScope, stableQaResources } from "./landing-qa-readonly.mjs";

export const QA_ARCHIVE_VERIFY_CHECKS = Object.freeze([
  "actual-version-health",
  "admin-auth-rejected",
  "sqlite-authenticated-read",
  "receiver-auth-rejected",
  "receiver-authenticated-missing-run",
]);
const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const PROOF_FILES = Object.freeze([
  "proof/preflight.json",
  "proof/stage.json",
  "proof/business.json",
  "proof/verify-local.mjs",
  "proof/provenance.json",
]);
const STATE_KEYS = [
  "exists",
  "migrationTag",
  "namespaceId",
  "deploymentId",
  "versionId",
  "versionTag",
  "versionMessage",
];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const encode = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const blocked = () => {
  throw new Error("QA archive blocked: incomplete or changed accepted evidence");
};

function guard(action) {
  try {
    return action();
  } catch {
    return blocked();
  }
}

function safePath(base, path, directory = false) {
  const root = resolve(base),
    target = resolve(root, path),
    local = relative(root, target);
  assert.ok(!isAbsolute(local) && !local.split(sep).includes(".."));
  const paths = [root];
  if (local) for (const part of local.split(sep)) paths.push(join(paths.at(-1), part));
  for (let index = 0; index < paths.length; index++) {
    const stat = lstatSync(paths[index]);
    assert.equal(stat.isSymbolicLink(), false);
    if (index < paths.length - 1 || directory) assert.equal(stat.isDirectory(), true);
    else {
      assert.equal(stat.isFile(), true);
      assert.ok(stat.size <= 16 * 1024 * 1024);
    }
  }
  return target;
}

function bytes(base, path) {
  return readFileSync(safePath(base, path));
}
function utf8(value) {
  assert.ok(!(value[0] === 0xef && value[1] === 0xbb && value[2] === 0xbf));
  return new TextDecoder("utf-8", { fatal: true }).decode(value);
}
function parse(value) {
  return JSON.parse(utf8(value));
}
function parsed(base, path) {
  return parse(bytes(base, path));
}
function record(path, value) {
  return { path, bytes: value.length, sha256: digest(value) };
}
function allowedKeys(value, keys) {
  assert.ok(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => keys.includes(key)),
  );
}

function archiveLocation(directory) {
  const location = resolve(directory),
    releaseId = basename(location),
    parent = dirname(location);
  assert.ok(UUID.test(releaseId));
  assert.equal(basename(parent), "local-qa-releases");
  const common = dirname(parent);
  safePath(common, join("local-qa-releases", releaseId), true);
  return { location, common, releaseId };
}

function workerExports(value) {
  const ast = ts.createSourceFile("worker.js", utf8(value), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  assert.equal(ast.parseDiagnostics.length, 0);
  const classes = new Set();
  let journal,
    handler = false;
  for (const statement of ast.statements) {
    if (ts.isClassDeclaration(statement) && statement.name) {
      classes.add(statement.name.text);
      if (
        statement.name.text === "LandingQaJournal" &&
        statement.modifiers?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword)
      )
        journal = statement.name.text;
    }
    if (ts.isVariableStatement(statement))
      for (const item of statement.declarationList.declarations)
        if (ts.isIdentifier(item.name) && item.initializer && ts.isClassExpression(item.initializer))
          classes.add(item.name.text);
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) handler = true;
    if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    )
      for (const item of statement.exportClause.elements) {
        if (!item.isTypeOnly && item.name.text === "LandingQaJournal")
          journal = item.propertyName?.text ?? item.name.text;
        if (!item.isTypeOnly && item.name.text === "default") handler = true;
      }
  }
  assert.ok(journal && classes.has(journal) && handler);
}

function artifactFiles(directory) {
  const folder = safePath(directory, "artifact", true);
  assert.deepEqual(readdirSync(folder).sort(), [...QA_ARTIFACT_FILES].sort());
  return QA_ARTIFACT_FILES.map((path) => {
    const value = bytes(directory, "artifact/" + path);
    if (path === "worker.js") workerExports(value);
    else {
      const config = parse(value);
      validateQaConfig(config);
      assert.equal(config.main, "worker.js");
    }
    return record(path, value);
  });
}

function artifactDigest(files) {
  return digest(JSON.stringify({ version: 1, kind: "landing-qa-artifact", files }));
}

function validateProvenance(proof) {
  assert.ok(Number.isSafeInteger(proof?.number) && proof.number > 0);
  assert.ok(
    SHA.test(proof?.mainSha ?? "") && SHA.test(proof?.pr?.headRefOid ?? "") && SHA.test(proof?.trees?.head ?? ""),
  );
  assert.equal(proof.pr.state, "MERGED");
  assert.equal(proof.pr.baseRefName, "main");
  assert.equal(proof.pr.mergeCommit?.oid, proof.mainSha);
  assert.equal(proof.trees.head, proof.trees.merge);
  assert.ok(localStatusPasses(proof.local, proof.pr.headRefOid));
}

function validateReceipts(proof, receipt, stage, business, checker, artifacts) {
  validateProvenance(proof);
  const head = proof.pr.headRefOid,
    tree = proof.trees.head;
  assert.ok(validReceipt(receipt, head, tree));
  allowedKeys(receipt, ["version", "head", "tree", "checks", "at"]);
  for (const check of receipt.checks) allowedKeys(check, ["name", "status", "ms"]);
  allowedKeys(stage, ["version", "kind", "head", "tree", "toolchain", "at", "build", "check", "business"]);
  allowedKeys(stage.toolchain, ["node", "wrangler"]);
  allowedKeys(stage.build, ["status", "artifactSha256"]);
  allowedKeys(stage.check, ["path", "sha256"]);
  assert.match(stage?.toolchain?.node ?? "", /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/);
  assert.match(stage?.toolchain?.wrangler ?? "", /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/);
  assert.ok(validQaStage(stage, head, tree, stage.toolchain));
  const { evidenceSha256, ...stageBusiness } = stage.business;
  assert.deepEqual(stageBusiness, business.value);
  assert.equal(evidenceSha256, digest(business.bytes));
  assert.equal(stage.check.path, QA_CHECK_PATH);
  assert.equal(stage.check.sha256, digest(checker));
  utf8(checker);
  const businessKeys = [
    "kind",
    "environment",
    "sourceTree",
    "trackerChainTested",
    "remoteBindings",
    "mocked",
    "checks",
    "cloudflareJsdTested",
    "artifactSha256",
    "artifactConfigSha256",
  ];
  assert.ok(Object.keys(business.value).every((key) => businessKeys.includes(key)));
  assert.equal(business.value.cloudflareJsdTested, false);
  assert.equal(business.value.artifactSha256, artifacts.find((file) => file.path === "worker.js").sha256);
  assert.equal(business.value.artifactConfigSha256, artifacts.find((file) => file.path === "wrangler.json").sha256);
}

/** Freeze raw, already accepted local receipts. The caller copies artifact/ before invoking this. */
export function writeQaArchiveProof(directory, proof, root = process.cwd()) {
  return guard(() => {
    const { location, common } = archiveLocation(directory);
    assert.ok(readdirSync(location).every((name) => !["proof", "evidence.json"].includes(name)));
    validateProvenance(proof);
    const head = proof.pr.headRefOid;
    const receipt = bytes(common, join("local-release-evidence", head, "preflight.json"));
    const stage = bytes(common, join("local-qa-release-evidence", head, "stage.json"));
    const business = bytes(common, join("local-qa-release-evidence", head, "business.json"));
    const checker = bytes(root, QA_CHECK_PATH);
    const receiptValue = parse(receipt),
      stageValue = parse(stage),
      businessValue = parse(business);
    assert.deepEqual(receiptValue, proof.receipt);
    assert.deepEqual(stageValue, proof.stage);
    assert.deepEqual(businessValue, proof.business);
    const files = artifactFiles(location),
      artifactSha256 = artifactDigest(files);
    validateReceipts(proof, receiptValue, stageValue, { value: businessValue, bytes: business }, checker, files);
    assert.deepEqual(stageValue.toolchain, qaToolchain(root));
    assert.equal(artifactSha256, qaArtifactSha256(root));
    assert.equal(artifactSha256, stageValue.build.artifactSha256);
    const provenance = encode({
      number: proof.number,
      mainSha: proof.mainSha,
      pr: {
        state: proof.pr.state,
        mergeCommit: { oid: proof.pr.mergeCommit.oid },
        baseRefName: proof.pr.baseRefName,
        headRefOid: head,
      },
      trees: { head: proof.trees.head, merge: proof.trees.merge },
      local: { sha: proof.local.sha, statuses: proof.local.statuses.map(({ context, state }) => ({ context, state })) },
    });
    const values = [receipt, stage, business, checker, provenance];
    const manifest = {
      version: 1,
      kind: "landing-qa-archive",
      pr: proof.number,
      head,
      mergeSha: proof.mainSha,
      tree: proof.trees.head,
      artifactSha256,
      files: [
        ...files.map((item) => ({ ...item, path: "artifact/" + item.path })),
        ...PROOF_FILES.map((path, index) => record(path, values[index])),
      ],
    };
    mkdirSync(join(location, "proof"));
    for (let index = 0; index < PROOF_FILES.length; index++)
      writeFileSync(join(location, PROOF_FILES[index]), values[index], { flag: "wx" });
    writeFileSync(join(location, "evidence.json"), encode(manifest), { flag: "wx" });
    return manifest;
  });
}

/** This validates local provenance only; it does not turn a failed release into an accepted one. */
export function readQaArchiveProof(directory) {
  return guard(() => {
    const { location } = archiveLocation(directory);
    const manifestBytes = bytes(location, "evidence.json"),
      manifest = parse(manifestBytes);
    assert.deepEqual(manifestBytes, encode(manifest));
    allowedKeys(manifest, ["version", "kind", "pr", "head", "mergeSha", "tree", "artifactSha256", "files"]);
    assert.equal(manifest.version, 1);
    assert.equal(manifest.kind, "landing-qa-archive");
    assert.ok(
      SHA.test(manifest.head ?? "") &&
        SHA.test(manifest.mergeSha ?? "") &&
        SHA.test(manifest.tree ?? "") &&
        HASH.test(manifest.artifactSha256 ?? ""),
    );
    assert.ok(Number.isSafeInteger(manifest.pr) && manifest.pr > 0);
    const expectedPaths = [...QA_ARTIFACT_FILES.map((path) => "artifact/" + path), ...PROOF_FILES];
    assert.deepEqual(
      manifest.files?.map((item) => item.path),
      expectedPaths,
    );
    safePath(location, "proof", true);
    assert.deepEqual(readdirSync(join(location, "proof")).sort(), PROOF_FILES.map((path) => basename(path)).sort());
    for (const item of manifest.files) assert.deepEqual(item, record(item.path, bytes(location, item.path)));
    const artifacts = artifactFiles(location),
      artifactSha256 = artifactDigest(artifacts);
    assert.equal(artifactSha256, manifest.artifactSha256);
    const proof = parsed(location, "proof/provenance.json"),
      receipt = parsed(location, "proof/preflight.json"),
      stage = parsed(location, "proof/stage.json"),
      business = bytes(location, "proof/business.json"),
      checker = bytes(location, "proof/verify-local.mjs");
    allowedKeys(proof, ["number", "mainSha", "pr", "trees", "local"]);
    allowedKeys(proof.pr, ["state", "mergeCommit", "baseRefName", "headRefOid"]);
    allowedKeys(proof.pr.mergeCommit, ["oid"]);
    allowedKeys(proof.trees, ["head", "merge"]);
    allowedKeys(proof.local, ["sha", "statuses"]);
    for (const status of proof.local.statuses) allowedKeys(status, ["context", "state"]);
    validateReceipts(proof, receipt, stage, { bytes: business, value: parse(business) }, checker, artifacts);
    assert.equal(proof.number, manifest.pr);
    assert.equal(proof.mainSha, manifest.mergeSha);
    assert.equal(proof.pr.headRefOid, manifest.head);
    assert.equal(proof.trees.head, manifest.tree);
    assert.equal(stage.build.artifactSha256, artifactSha256);
    return manifest;
  });
}

function currentIdentity(current) {
  assert.equal(current?.exists, true);
  assert.equal(current.migrationTag, "landing-qa-v1");
  assert.match(current.namespaceId ?? "", /^[a-f0-9]{32}$/);
  assert.ok(UUID.test(current.versionId ?? "") && UUID.test(current.deploymentId ?? ""));
  const match =
    /^commit=([a-f0-9]{40}) source=local-qa pr=https:\/\/github\.com\/isuyee88\/keitaro-benchmark-cf\/pull\/([1-9][0-9]*) release=([a-f0-9-]{36})$/.exec(
      current.versionMessage ?? "",
    );
  assert.ok(match && UUID.test(match[3]));
  assert.equal(current.versionTag, "gh-" + match[1]);
  const prNumber = Number(match[2]);
  assert.ok(Number.isSafeInteger(prNumber));
  return { sha: match[1], prNumber, releaseId: match[3] };
}

export const QA_CONFIRM_INPUTS = Object.freeze([
  "qa/landing-receiver",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "ops/scripts/dev/landing-qa-stage.mjs",
  "ops/scripts/dev/landing-qa-evidence.mjs",
]);
export const QA_CONFIRM_VALIDATORS = Object.freeze([
  "ops/scripts/dev/landing-qa-confirm.mjs",
  "ops/scripts/dev/landing-qa-archive.mjs",
  "ops/scripts/dev/landing-qa-readonly.mjs",
  "ops/scripts/dev/landing-qa-evidence.mjs",
  "ops/scripts/dev/preflight-evidence.mjs",
  "ops/scripts/dev/local-release-evidence.mjs",
  "ops/scripts/ci/release-evidence.mjs",
  "ops/scripts/ci/release-record.mjs",
]);
const FIRST_FAILURE_FILES = Object.freeze(
  [
    "before.json",
    "cloudflare.json",
    "evidence.json",
    "reconciliation.json",
    "release.json",
    "upload.json",
    ...QA_ARTIFACT_FILES.map((path) => "artifact/" + path),
    ...PROOF_FILES,
  ].sort(),
);

/** Original first-upload failure remains a failure; this grants no accepted authority. */
export function readQaFirstFailure(common, releaseId) {
  return guard(() => {
    assert.match(releaseId, UUID);
    const directory = safePath(common, join("local-qa-releases", releaseId), true);
    assert.deepEqual(
      readdirSync(directory).sort(),
      [
        "artifact",
        "proof",
        "before.json",
        "cloudflare.json",
        "evidence.json",
        "reconciliation.json",
        "release.json",
        "upload.json",
      ].sort(),
    );
    const proof = readQaArchiveProof(directory),
      release = parsed(directory, "release.json");
    allowedKeys(release, [
      "kind",
      "status",
      "sha",
      "tree",
      "prNumber",
      "releaseId",
      "message",
      "failedStep",
      "uploadAttempted",
      "recovery",
      "errorCode",
    ]);
    assert.equal(release.kind, "landing-qa-release");
    assert.equal(release.status, "failure");
    assert.equal(release.failedStep, "verify");
    assert.equal(release.uploadAttempted, true);
    assert.equal(release.errorCode, "QA_RELEASE_FAILED");
    assert.deepEqual(release.recovery, {
      action: "forward",
      reason: "Initial SQLite DO creation cannot be undone; preserve resources",
    });
    assert.equal(release.releaseId, releaseId);
    assert.equal(release.sha, proof.mergeSha);
    assert.equal(release.tree, proof.tree);
    assert.equal(release.prNumber, proof.pr);
    const state = parsed(directory, "cloudflare.json");
    assert.deepEqual(Object.keys(state).sort(), [...STATE_KEYS].sort());
    const identity = currentIdentity(state);
    assert.deepEqual(identity, { sha: release.sha, prNumber: release.prNumber, releaseId });
    assert.equal(release.message, state.versionMessage);
    assert.deepEqual(parsed(directory, "reconciliation.json"), state);
    const before = parsed(directory, "before.json"),
      upload = parsed(directory, "upload.json");
    assert.deepEqual(Object.keys(before).sort(), ["resources", "state"]);
    assert.deepEqual(before.state, { exists: false });
    assert.equal(before.resources.serviceExists, false);
    assertQaResourceScope(before.resources, before.resources.zone.account.id);
    allowedKeys(upload, ["completed", "outputSha256"]);
    assert.equal(upload.completed, true);
    assert.match(upload.outputSha256, HASH);
    return {
      identity,
      state,
      proof,
      before,
      files: FIRST_FAILURE_FILES.map((path) => record(path, bytes(directory, path))),
    };
  });
}

/** Discover final records only; failed/pending attempts never authorize a baseline. */
export function qaConfirmationCandidates(common, releaseId) {
  assert.match(releaseId, UUID);
  const base = join(common, "local-qa-confirmations");
  try {
    lstatSync(base);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  safePath(common, "local-qa-confirmations", true);
  const matches = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!UUID.test(entry.name)) continue;
    assert.ok(entry.isDirectory() && !entry.isSymbolicLink());
    const directory = safePath(base, entry.name, true);
    try {
      lstatSync(join(directory, "confirmation.json"));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const value = parsed(directory, "confirmation.json");
    if (value.releaseId === releaseId) matches.push({ directory, value, confirmationId: entry.name });
  }
  return matches;
}

export function readQaFirstConfirmation(common, releaseId) {
  return guard(() => {
    const matches = qaConfirmationCandidates(common, releaseId);
    assert.equal(matches.length, 1, "Expected exactly one QA confirmation");
    const { directory, value, confirmationId } = matches[0];
    assert.deepEqual(readdirSync(directory).sort(), ["confirmation.json", "validator"]);
    assert.deepEqual(bytes(directory, "confirmation.json"), encode(value));
    allowedKeys(value, [
      "version",
      "kind",
      "status",
      "releaseId",
      "confirmationId",
      "at",
      "original",
      "context",
      "before",
      "after",
      "verification",
    ]);
    assert.equal(value.version, 1);
    assert.equal(value.kind, "landing-qa-first-upload-confirmation");
    assert.equal(value.status, "success");
    assert.equal(value.confirmationId, confirmationId);
    assert.equal(new Date(value.at).toISOString(), value.at);
    const original = readQaFirstFailure(common, releaseId);
    assert.deepEqual(value.original, original);
    assert.deepEqual(value.before, value.after);
    assert.deepEqual(Object.keys(value.before).sort(), ["resources", "state"]);
    assert.deepEqual(value.before.state, original.state);
    assertQaResourceScope(value.before.resources, original.before.resources.zone.account.id);
    assert.equal(value.before.resources.zone.id, original.before.resources.zone.id);
    assert.deepEqual(stableQaResources(value.before.resources), value.before.resources);
    assert.deepEqual(value.verification, {
      status: "all-passed",
      versionId: original.state.versionId,
      deploymentId: original.state.deploymentId,
      checks: QA_ARCHIVE_VERIFY_CHECKS,
      trackerChainTested: false,
    });
    const context = value.context;
    allowedKeys(context, ["source", "secretsSha256", "archive", "validator", "toolchain"]);
    assert.match(context.secretsSha256, HASH);
    assert.deepEqual(context.archive, original.files);
    assert.equal(context.source.mergeSha, original.proof.mergeSha);
    allowedKeys(context.source, ["sha", "tree", "mergeSha", "inputs"]);
    assert.match(context.source.sha, SHA);
    assert.match(context.source.tree, SHA);
    const inputPaths = context.source.inputs.map((item) => item.path);
    assert.deepEqual(inputPaths, [...new Set(inputPaths)].sort());
    for (const required of QA_CONFIRM_INPUTS.filter((path) => path !== "qa/landing-receiver"))
      assert.ok(inputPaths.includes(required));
    assert.ok(inputPaths.includes(QA_CHECK_PATH) && inputPaths.includes("qa/landing-receiver/src/worker.ts"));
    for (const item of context.source.inputs) {
      allowedKeys(item, ["path", "oid", "bytes", "sha256"]);
      assert.ok(QA_CONFIRM_INPUTS.includes(item.path) || /^qa\/landing-receiver\/[A-Za-z0-9_./-]+$/.test(item.path));
      assert.ok(!item.path.split("/").includes(".."));
      assert.match(item.oid, SHA);
      assert.match(item.sha256, HASH);
      assert.ok(Number.isSafeInteger(item.bytes) && item.bytes >= 0);
    }
    assert.equal(
      context.source.inputs.find((item) => item.path === QA_CHECK_PATH).sha256,
      original.proof.files.find((item) => item.path === "proof/verify-local.mjs").sha256,
    );
    assert.equal(context.validator.kind, "landing-qa-confirmation-v1");
    allowedKeys(context.validator, ["kind", "files"]);
    assert.deepEqual(
      context.validator.files.map((item) => item.path),
      QA_CONFIRM_VALIDATORS,
    );
    assert.deepEqual(
      readdirSync(safePath(directory, "validator", true)).sort(),
      QA_CONFIRM_VALIDATORS.map((path) => basename(path)).sort(),
    );
    for (const item of context.validator.files)
      assert.deepEqual(item, record(item.path, bytes(directory, "validator/" + basename(item.path))));
    allowedKeys(context.toolchain, ["node", "wrangler"]);
    assert.match(context.toolchain.node, /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/);
    assert.match(context.toolchain.wrangler, /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/);
    return value;
  });
}

/** Return the accepted original state, including its original deploymentId. No new deployment is accepted. */
export function qaAcceptedArchiveBase(common, current) {
  return guard(() => {
    const identity = currentIdentity(current),
      directory = safePath(common, join("local-qa-releases", identity.releaseId), true);
    const release = parsed(directory, "release.json");
    if (release.status === "failure") {
      const confirmed = readQaFirstConfirmation(common, identity.releaseId),
        state = confirmed.after.state;
      for (const key of STATE_KEYS.filter((key) => key !== "deploymentId")) assert.equal(state[key], current[key]);
      return { ...state, accepted: true };
    }
    const proof = readQaArchiveProof(directory),
      verified = parsed(directory, "verification.json"),
      observed = parsed(directory, "cloudflare.json");
    assert.equal(release.kind, "landing-qa-release");
    assert.equal(release.status, "success");
    assert.equal(release.sha, identity.sha);
    assert.equal(release.releaseId, identity.releaseId);
    assert.equal(release.prNumber, identity.prNumber);
    assert.equal(release.message, current.versionMessage);
    assert.equal(release.sha, proof.mergeSha);
    assert.equal(release.tree, proof.tree);
    assert.equal(release.prNumber, proof.pr);
    const state = Object.fromEntries(STATE_KEYS.map((key) => [key, release[key]]));
    assert.deepEqual(observed, state);
    currentIdentity(state);
    for (const key of STATE_KEYS.filter((key) => key !== "deploymentId")) assert.equal(state[key], current[key]);
    assert.equal(verified.status, "all-passed");
    assert.equal(verified.versionId, state.versionId);
    assert.equal(verified.trackerChainTested, false);
    assert.deepEqual(verified.checks, QA_ARCHIVE_VERIFY_CHECKS);
    if (Object.hasOwn(verified, "deploymentId")) assert.equal(verified.deploymentId, state.deploymentId);
    return { ...state, accepted: true };
  });
}

export function readQaAcceptedArchive(common, current) {
  return guard(() => {
    const baseline = qaAcceptedArchiveBase(common, current);
    assert.equal(baseline.deploymentId, current.deploymentId);
    return { ...current, accepted: true };
  });
}
