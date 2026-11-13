import test from "node:test";
import assert from "node:assert/strict";
const release = await import("./manual-release.mjs").catch(() => ({}));
const sha = "c".repeat(40),
  head = "a".repeat(40),
  tree = "b".repeat(40);
const releaseId = "f7343320-4e60-4b18-9568-473f6e4c1990";
const proof = () => ({
  number: 279,
  mainSha: sha,
  pr: { state: "MERGED", baseRefName: "main", headRefOid: head, mergeCommit: { oid: sha } },
  local: { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
  trees: { head: tree, merge: tree },
  receipt: {
    version: 1,
    head,
    tree,
    checks: ["lint", "typecheck", "unit", "scripts", "codex"].map((name) => ({ name, status: 0 })),
  },
  stage: {
    version: 1,
    mode: "local-remote",
    head,
    tree,
    build: { status: 0, artifactSha256: "d".repeat(64) },
    bundle: { status: 0 },
    check: { sha256: "f".repeat(64) },
    business: {
      base: "http://127.0.0.1:8809",
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      checks: [{ name: "real-api", status: 0 }],
      evidenceSha256: "e".repeat(64),
    },
  },
});
function fixture({ dirty = false, main = sha, evidence = proof() } = {}) {
  const calls = [];
  const invoke = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd !== "git") throw new Error("Unexpected platform invocation");
    return {
      status: 0,
      stdout: args[0] === "status" ? (dirty ? " M file\n" : "") : args[1] === "HEAD^{tree}" ? tree + "\n" : sha + "\n",
    };
  };
  const deploy = async (input) => {
    calls.push(["deploy", input]);
    return { sha, versionId: "version", releaseId };
  };
  return {
    calls,
    options: { invoke, api: () => ({ object: { sha: main } }), evidence: () => evidence, deploy, id: () => releaseId },
  };
}
test("manual release uses local guarded deployment without Actions calls", async () => {
  const f = fixture();
  const result = await release.manualRelease(f.options);
  assert.equal(result.releaseId, releaseId);
  const input = f.calls.find((c) => c[0] === "deploy")?.[1];
  assert.equal(input?.identity.sha, sha);
  assert.equal(input?.identity.tree, tree);
  assert.equal(input?.identity.prNumber, 279);
  assert.match(input?.identity.message ?? "", /source=local/);
  assert.ok(f.calls.every((c) => !["gh", "wrangler"].includes(c[0])));
});
for (const [name, patch] of [
  ["dirty checkout", { dirty: true }],
  ["stale main", { main: head }],
  ["missing local status", { evidence: { ...proof(), local: { sha: head, statuses: [] } } }],
  ["changed merge tree", { evidence: { ...proof(), trees: { head: tree, merge: sha } } }],
  ["unmerged PR", { evidence: { ...proof(), pr: { ...proof().pr, state: "OPEN" } } }],
  [
    "mocked business evidence",
    { evidence: { ...proof(), stage: { ...proof().stage, business: { ...proof().stage.business, mocked: true } } } },
  ],
])
  test(`manual release blocks ${name} before deployment`, async () => {
    const f = fixture(patch);
    await assert.rejects(release.manualRelease(f.options));
    assert.ok(!f.calls.some((c) => c[0] === "deploy"));
  });
test("invalid release identity and failed git reads cannot deploy", async () => {
  const f = fixture();
  await assert.rejects(release.manualRelease({ ...f.options, id: () => "invalid" }));
  await assert.rejects(release.manualRelease({ ...f.options, invoke: () => ({ status: 1 }) }));
  assert.ok(!f.calls.some((c) => c[0] === "deploy"));
});
test("shared migration runs one real expand-only guard before apply", () => {
  const calls = [];
  release.guardedMigration("prod", {
    env: {},
    runNode: (args) => calls.push(["node", ...args]),
    runWrangler: (args) => calls.push(["wrangler", ...args]),
  });
  assert.deepEqual(calls, [
    ["node", "ops/scripts/dev/expand-only-guard.mjs"],
    ["wrangler", "d1", "migrations", "apply", "--remote", "keitaro-benchmark-db"],
  ]);
});
test("mock guard, guard rejection and invalid migration targets cannot write", () => {
  let writes = 0;
  assert.throws(
    () =>
      release.guardedMigration("prod", {
        env: { EOG_MOCK_APPLIED: "fake" },
        runNode: () => {},
        runWrangler: () => writes++,
      }),
    /mock/i,
  );
  assert.throws(
    () =>
      release.guardedMigration("prod", {
        env: {},
        runNode: () => {
          throw new Error("blocked");
        },
        runWrangler: () => writes++,
      }),
    /blocked/,
  );
  assert.throws(() => release.guardedMigration("unknown", { runNode: () => {}, runWrangler: () => writes++ }));
  assert.equal(writes, 0);
});
test("preview migration retains its isolated configuration", () => {
  const calls = [];
  release.guardedMigration("preview", { runNode: () => assert.fail(), runWrangler: (args) => calls.push(args) });
  assert.deepEqual(calls, [
    ["d1", "migrations", "apply", "--remote", "PREVIEW_DB", "--config", "wrangler.preview-migrations.jsonc"],
  ]);
});
