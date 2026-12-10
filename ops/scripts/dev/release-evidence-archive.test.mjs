import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  archiveRelease,
  readArchive,
  listArchives,
  resolveReleaseId,
  syncToR2,
  sourceRoot,
  archiveRoot,
} from "./release-evidence-archive.mjs";

const UUID = "11111111-1111-4111-8111-111111111111";

function seed(common, releaseId = UUID) {
  const src = sourceRoot(common, releaseId);
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "release.json"), JSON.stringify({ releaseId, sha: "a".repeat(40), status: "success" }));
  writeFileSync(join(src, "cloudflare-release.json"), JSON.stringify({ releaseId }));
  mkdirSync(join(src, "nested"), { recursive: true });
  writeFileSync(join(src, "nested", "receipt.json"), JSON.stringify({ ok: true }));
  return src;
}

test("archiveRelease produces a verifiable deterministic archive with a treeSha256 manifest", (t) => {
  const common = mkdtempSync(join(tmpdir(), "evidence-archive-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  seed(common);
  const first = archiveRelease({ common, releaseId: UUID });
  assert.equal(first.manifest.kind, "release-evidence-archive");
  assert.equal(first.manifest.count, 3);
  assert.match(first.manifest.treeSha256, /^[0-9a-f]{64}$/);
  const manifestPath = join(archiveRoot(common, UUID), "MANIFEST.json");
  assert.ok(existsSync(manifestPath));
  assert.ok(existsSync(join(archiveRoot(common, UUID), "release.json")));
  assert.ok(existsSync(join(archiveRoot(common, UUID), "nested", "receipt.json")));

  // 确定性：同一输入重新归档 -> 相同 treeSha256（归档元数据时间戳不影响树哈希）。
  const second = archiveRelease({ common, releaseId: UUID });
  assert.equal(second.manifest.treeSha256, first.manifest.treeSha256);

  // 回读校验通过。
  const summary = readArchive({ common, releaseId: UUID });
  assert.equal(summary.verified, true);
  assert.equal(summary.releaseId, UUID);
  assert.equal(summary.treeSha256, first.manifest.treeSha256);
});

test("readArchive detects a tampered archived file and a rewritten source tree", (t) => {
  const common = mkdtempSync(join(tmpdir(), "evidence-tamper-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  seed(common);
  const before = archiveRelease({ common, releaseId: UUID }).manifest.treeSha256;

  // 篡改归档内文件 -> 校验失败（拒绝带回读状态的损坏归档）。
  writeFileSync(join(archiveRoot(common, UUID), "release.json"), JSON.stringify({ tampered: true }));
  assert.throws(() => readArchive({ common, releaseId: UUID }), /digest mismatch/);

  // 重写源证据树 -> treeSha256 变化，重新归档覆盖损坏副本后回读通过。
  writeFileSync(join(sourceRoot(common, UUID), "release.json"), JSON.stringify({ changed: true }));
  const after = archiveRelease({ common, releaseId: UUID });
  assert.notEqual(after.manifest.treeSha256, before);
  assert.equal(readArchive({ common, releaseId: UUID }).verified, true);
});

test("resolveReleaseId picks latest and validates nonexistent ids; listArchives reports archived ids", (t) => {
  const common = mkdtempSync(join(tmpdir(), "evidence-list-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  seed(common);
  assert.equal(resolveReleaseId({ common, releaseId: "latest" }), UUID);
  assert.throws(
    () => resolveReleaseId({ common, releaseId: "22222222-2222-4222-8222-222222222222" }),
    /no source evidence/,
  );
  assert.deepEqual(listArchives({ common }), []); // 尚未归档
  archiveRelease({ common, releaseId: UUID });
  assert.deepEqual(listArchives({ common }), [UUID]);
});

test("syncToR2 with no bucket skips safely and leaves a clear reason", (t) => {
  const common = mkdtempSync(join(tmpdir(), "evidence-sync-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  seed(common);
  archiveRelease({ common, releaseId: UUID });
  const result = syncToR2({ common, releaseId: UUID, bucket: undefined, prefix: "release-evidence" });
  assert.equal(result.skipped, true);
  assert.match(result.reason, /no R2 bucket configured/);
  assert.equal(result.objects.length, 0);
  // 未归档的 release 不可 sync
  assert.throws(
    () => syncToR2({ common, releaseId: "22222222-2222-4222-8222-222222222222", bucket: "x" }),
    /no release evidence archive/,
  );
});
