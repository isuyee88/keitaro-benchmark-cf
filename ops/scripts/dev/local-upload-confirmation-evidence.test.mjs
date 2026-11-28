import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  rmSync,
  readFileSync,
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
  linkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const api = await import("./local-upload-confirmation-evidence.mjs").catch(() => ({}));
test("confirmation permits the reviewed QA cache regression but excludes application changes", () => {
  assert.ok(api.TRACKER_CONFIRMATION_PATHS.has("ops/scripts/dev/landing-qa-release-adapter.test.mjs"));
  assert.equal(api.TRACKER_CONFIRMATION_PATHS.has("qa/landing-receiver/src/worker.ts"), false);
  assert.equal(api.TRACKER_CONFIRMATION_PATHS.has("src/app.ts"), false);
  assert.equal(api.TRACKER_CONFIRMATION_PATHS.has("package-lock.json"), false);
});
const id = "11111111-1111-4111-8111-111111111111",
  old = "22222222-2222-4222-8222-222222222222",
  version = "33333333-3333-4333-8333-333333333333",
  sha = "a".repeat(40),
  message = "fixed-message";
const context = {
  expectedRemote: { deploymentId: id, versionId: version, versionTag: "gh-" + sha, versionMessage: message },
  previousRemote: { deploymentId: old },
};

test("all four failed upload shapes include v2 fixture archive bytes in their manifest", (t) => {
  const common = mkdtempSync(join(tmpdir(), "confirm-fixture-shapes-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  for (const [index, names] of [
    api.ORIGINAL_FILES,
    api.POST_UPLOAD_FILES,
    api.CAPTURE_FAIL_FILES,
    api.UPLOAD_THREW_FILES,
  ].entries()) {
    const releaseId = `0000000${index}-1111-4111-8111-111111111111`;
    const directory = join(common, "local-releases", releaseId);
    mkdirSync(directory, { recursive: true });
    for (const name of names) writeFileSync(join(directory, name), JSON.stringify({ releaseId }));
    const path = join(directory, "fixture-stage-archive.json");
    writeFileSync(path, JSON.stringify({ business: "{}", remote: "{}" }));
    const before = api.readOriginalArchive(common, releaseId);
    assert.ok(before.files.some((f) => f.path === "fixture-stage-archive.json" && f.bytes > 0));
    writeFileSync(path, JSON.stringify({ business: "tampered", remote: "{}" }));
    assert.notDeepEqual(api.readOriginalArchive(common, releaseId).files, before.files);
  }
});
test("failed uploads hash the remote preview archive and reject two conflicting stage archives", (t) => {
  const common = mkdtempSync(join(tmpdir(), "confirm-preview-shapes-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  const directory = join(common, "local-releases", id);
  mkdirSync(directory, { recursive: true });
  for (const name of api.CAPTURE_FAIL_FILES) writeFileSync(join(directory, name), JSON.stringify({ releaseId: id }));
  const path = join(directory, "remote-preview-stage-archive.json");
  writeFileSync(path, JSON.stringify({ business: "{}", preview: "{}" }));
  const before = api.readOriginalArchive(common, id);
  assert.ok(before.files.some((f) => f.path === "remote-preview-stage-archive.json" && f.bytes > 0));
  writeFileSync(path, JSON.stringify({ business: "tampered", preview: "{}" }));
  assert.notDeepEqual(api.readOriginalArchive(common, id).files, before.files);
  writeFileSync(join(directory, "fixture-stage-archive.json"), "{}");
  assert.throws(() => api.readOriginalArchive(common, id), /original_archive_ambiguous_stage/);
});

const active = {
  id,
  resource_role: "production",
  worker_version_id: version,
  worker_version_tag: "gh-" + sha,
  release_message: message,
  evidence: "deployment:" + id,
  revoked_at: null,
};
test("capture before proves revoked old release and no candidate or active row", () => {
  assert.equal(typeof api.assertCaptureState, "function");
  api.assertCaptureState(
    [{ id: old, resource_role: "production", revoked_at: "2026-11-14T00:00:00Z" }],
    context,
    "before",
  );
  for (const rows of [
    [],
    [active],
    [{ id: old, resource_role: "production", revoked_at: null }],
    [{ id: old, resource_role: "production", revoked_at: "x" }, active],
  ])
    assert.throws(() => api.assertCaptureState(rows, context, "before"));
});
test("capture after requires exactly one matching active deployment and keeps old release revoked", () => {
  assert.equal(typeof api.assertCaptureState, "function");
  const revoked = { id: old, resource_role: "production", revoked_at: "2026-11-14T00:00:00Z" };
  api.assertCaptureState([revoked, active], context, "after");
  for (const patch of [
    { worker_version_id: old },
    { worker_version_tag: "wrong" },
    { release_message: "wrong" },
    { evidence: "wrong" },
    { revoked_at: "revoked" },
    { resource_role: "other" },
  ])
    assert.throws(() => api.assertCaptureState([revoked, { ...active, ...patch }], context, "after"));
  assert.throws(() => api.assertCaptureState([revoked, active, { ...active, id: version }], context, "after"));
});
test("strict output requires eight named passes, exact final summary and zero skipped or failed", () => {
  assert.equal(typeof api.strictVerificationProof, "function");
  const output =
    ["health", "spa-deeplink", "static-asset", "anon-401", "login", "me", "conversions-authed", "click-302"]
      .map((n) => "[prod-verify] ✅ " + n + " — passed")
      .join("\n") + "\n[prod-verify] PASS — passed=8 failed=0 skipped=0";
  assert.equal(api.strictVerificationProof(output).passed, 8);
  for (const text of [
    output.replace("passed=8", "passed=7"),
    output.replace("✅", "❌"),
    output + "\n[prod-verify] SKIP missing",
    output.replace("spa-deeplink", "health"),
  ])
    assert.throws(() => api.strictVerificationProof(text));
});

test("confirmed-upload authority reader exists separately from ordinary success records", () => {
  assert.equal(typeof api.readConfirmedUpload, "function");
  assert.throws(() => api.readConfirmedUpload({ common: "missing", releaseId: "invalid" }), /confirmation/);
});
test("authority file publication occurs only after successful write and fsync, exclusively", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "confirm-durable-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const fail of ["writeFileSync", "fsyncSync", "linkSync"]) {
    const path = join(dir, fail + ".json");
    const fs = {
      openSync,
      closeSync,
      writeFileSync,
      fsyncSync,
      linkSync,
      unlinkSync,
      [fail]: () => {
        throw Error("disk failure");
      },
    };
    assert.throws(() => api.durableExclusive(path, "data", fs));
    assert.equal(existsSync(path), false);
  }
  const path = join(dir, "good.json");
  api.durableExclusive(path, "first");
  assert.equal(readFileSync(path, "utf8"), "first");
  assert.throws(() => api.durableExclusive(path, "second"));
  assert.equal(readFileSync(path, "utf8"), "first");
  const cleanup = join(dir, "cleanup.json");
  api.durableExclusive(cleanup, "published", {
    openSync,
    closeSync,
    writeFileSync,
    fsyncSync,
    linkSync,
    unlinkSync: () => {
      throw Error("cleanup");
    },
  });
  assert.equal(readFileSync(cleanup, "utf8"), "published");
});
test("event journal is append-only and detects altered or removed sequence", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "confirm-events-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  api.appendConfirmationEvent(dir, "strict-intent", { contextSha256: "a".repeat(64) });
  api.appendConfirmationEvent(dir, "strict-passed", {});
  assert.equal(api.readConfirmationEvents(dir).length, 2);
  const first = join(dir, "0000-strict-intent.json"),
    bytes = readFileSync(first);
  writeFileSync(first, JSON.stringify({ ...JSON.parse(bytes), data: { bad: true } }));
  assert.throws(() => api.readConfirmationEvents(dir), /event_chain/);
  writeFileSync(first, bytes);
  unlinkSync(first);
  assert.throws(() => api.readConfirmationEvents(dir), /event_chain/);
});
test("strict proof rejects invented check names and conflicting extra summaries", () => {
  const output =
    ["health", "spa-deeplink", "static-asset", "anon-401", "login", "me", "conversions-authed", "click-302"]
      .map((n) => "[prod-verify] ✅ " + n + " — ok")
      .join("\n") + "\n[prod-verify] PASS — passed=8 failed=0 skipped=0";
  assert.equal(api.strictVerificationProof(output).passed, 8);
  assert.throws(() => api.strictVerificationProof(output.replace("click-302", "invented-check")));
  assert.throws(() => api.strictVerificationProof(output + "\n[prod-verify] FAIL — passed=7 failed=1 skipped=0"));
});

test("accepts a post-upload shape with the domain-reconcile diagnostic extra (f46c0c02)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "confirm-post-upload-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { ORIGINAL_FILES, POST_UPLOAD_FILES, readOriginalArchive } = api;
  const releaseId = "33333333-3333-4333-8333-333333333333";
  const names = [...POST_UPLOAD_FILES, "domain-reconcile.json"];
  for (const name of names) {
    const value =
      name === "release.json" ? { releaseId, failedStep: "lifecycle-after-upload", uploadAttempted: true } : { name };
    writeFileSync(join(dir, name), name.endsWith(".json") ? JSON.stringify(value) : "[prod-verify] PASS — passed=4\n");
  }
  const common = mkdtempSync(join(tmpdir(), "confirm-post-common-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  const archiveDir = join(common, "local-releases", releaseId);
  mkdirSync(archiveDir, { recursive: true });
  for (const name of names) writeFileSync(join(archiveDir, name), readFileSync(join(dir, name)));
  const result = readOriginalArchive(common, releaseId);
  assert.equal(result.shape, "post-upload-failed");
  assert.deepEqual(result.files.map((f) => f.path).sort(), [...POST_UPLOAD_FILES].sort());
  assert.equal(result.records["release.json"].failedStep, "lifecycle-after-upload");
});

test("original archive reader accepts the exact capture-register failure shape", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "confirm-original-capture-fail-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { ORIGINAL_FILES, CAPTURE_FAIL_FILES, readOriginalArchive } = api;
  assert.equal(typeof readOriginalArchive, "function");
  const releaseId = "11111111-1111-4111-8111-111111111111";
  for (const name of CAPTURE_FAIL_FILES) {
    const value =
      name === "release.json" ? { releaseId, failedStep: "capture-register", uploadAttempted: true } : { name };
    writeFileSync(
      join(dir, name),
      // verification-output.txt 是 strict 冒烟文本日志，真实归档里不是 JSON——必须只进字节清单。
      name.endsWith(".json") ? JSON.stringify(value) : "[prod-verify] PASS — passed=4\n",
    );
  }
  // API expects <common>/local-releases/<id>
  const common = mkdtempSync(join(tmpdir(), "confirm-common-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  const archiveDir = join(common, "local-releases", releaseId);
  mkdirSync(archiveDir, { recursive: true });
  for (const name of CAPTURE_FAIL_FILES) writeFileSync(join(archiveDir, name), readFileSync(join(dir, name)));
  const result = readOriginalArchive(common, releaseId);
  assert.equal(result.shape, "capture-register-failed");
  assert.deepEqual(
    result.files.map((f) => f.path),
    [...CAPTURE_FAIL_FILES].sort(),
  );
  assert.equal(result.records["release.json"].failedStep, "capture-register");
  // 文本产物只记字节，不解析为 JSON 记录（否则 Unexpected token 报错）。
  assert.equal(result.records["verification-output.txt"], undefined);
  assert.ok(result.files.some((f) => f.path === "verification-output.txt" && f.bytes > 0));
  // Original eight-file lifecycle-after-upload shape remains accepted.
  const uploadId = "22222222-2222-4222-8222-222222222222";
  const uploadDir = join(common, "local-releases", uploadId);
  mkdirSync(uploadDir, { recursive: true });
  for (const name of ORIGINAL_FILES) writeFileSync(join(uploadDir, name), JSON.stringify({ releaseId: uploadId }));
  assert.equal(readOriginalArchive(common, uploadId).shape, "upload-failed");
});
