import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildAdminWorkerDeployArgs, syncDeployAdminWorker } from "./sync-admin-worker-deploy.mjs";

test("buildAdminWorkerDeployArgs binds wrangler.admin.jsonc, dist/client, sha tag and releaseId", () => {
  const root = resolve("/tmp/fake-repo");
  const args = buildAdminWorkerDeployArgs({
    sha: "42fe301f95db1002433e3c8474b4e4c7706bc272",
    releaseId: "rel-123",
    root,
  });
  assert.deepEqual(args, [
    "deploy",
    "--config",
    resolve(root, "wrangler.admin.jsonc"),
    "--assets",
    resolve(root, "dist/client"),
    "--var",
    "ENVIRONMENT:prod",
    "--tag",
    "gh-42fe301f95db1002433e3c8474b4e4c7706bc272",
    "--message",
    "commit=42fe301f95db1002433e3c8474b4e4c7706bc272 source=local admin-sync release=rel-123",
  ]);
});

test("syncDeployAdminWorker skips when wrangler.admin.jsonc is absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-admin-skip-"));
  try {
    let called = false;
    const res = syncDeployAdminWorker({
      sha: "abc123",
      releaseId: "rel-1",
      root: dir,
      runWrangler: () => {
        called = true;
      },
    });
    assert.deepEqual(res, { skipped: true, reason: "no_admin_config" });
    assert.equal(called, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("syncDeployAdminWorker throws if dist/client is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-admin-nodist-"));
  try {
    writeFileSync(join(dir, "wrangler.admin.jsonc"), "{}\n");
    assert.throws(
      () =>
        syncDeployAdminWorker({
          sha: "abc123",
          releaseId: "rel-2",
          root: dir,
          runWrangler: () => {},
        }),
      /missing built assets directory/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("syncDeployAdminWorker invokes runWrangler with shared dist/client when present", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-admin-ok-"));
  try {
    writeFileSync(join(dir, "wrangler.admin.jsonc"), "{}\n");
    mkdirSync(join(dir, "dist", "client"), { recursive: true });
    let received = null;
    const res = syncDeployAdminWorker({
      sha: "abc123",
      releaseId: "rel-3",
      root: dir,
      runWrangler: (args) => {
        received = args;
      },
    });
    assert.equal(res.skipped, false);
    assert.deepEqual(received, res.args);
    assert.ok(received.includes("--assets"));
    assert.ok(received.includes(resolve(dir, "dist/client")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
