import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BYPASS_STAGE_REASON } from "./local-release-evidence.mjs";
const release = await import("./manual-release.mjs").catch(() => ({}));
const digest = (value) => createHash("sha256").update(value).digest("hex");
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
  const deploy = async (input, options) => {
    calls.push(["deploy", input, options]);
    return { sha, versionId: "version", releaseId };
  };
  const api = (path) => {
    if (path.includes("/pulls?"))
      return [{ number: 279, merged_at: "2026-01-01T00:00:00Z", merge_commit_sha: main, head: { sha: head } }];
    if (path.endsWith(`/git/commits/${head}`)) return { sha: head, tree: { sha: tree } };
    if (path.endsWith(`/git/commits/${main}`)) return { sha: main, tree: { sha: tree } };
    return { object: { sha: main } };
  };
  return {
    calls,
    options: { invoke, api, evidence: () => evidence, deploy, id: () => releaseId },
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
  assert.equal(input?.proof.stage.mode, "local-remote");
  assert.equal(input?.proof.evidenceMode, undefined);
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
test("bypass release skips evidence, keeps standard provenance and passes bypass to deployment", async () => {
  const f = fixture();
  f.options.evidence = () => {
    throw new Error("evidence must not be read in bypass mode");
  };
  const reasons = ["user explicitly approved bypass"];
  const result = await release.manualRelease({
    ...f.options,
    bypass: true,
    buildArtifact: () => "a".repeat(64),
    bypassReasons: reasons,
  });
  assert.equal(result.releaseId, releaseId);
  const [, input, options] = f.calls.find((c) => c[0] === "deploy");
  assert.equal(options.bypass, true);
  assert.deepEqual(input.identity.bypassReasons, reasons);
  assert.equal(input.identity.prNumber, 279);
  assert.match(
    input.identity.message,
    /^commit=[a-f0-9]{40} source=local pr=https:\/\/github\.com\/isuyee88\/keitaro-benchmark-cf\/pull\/279 release=[a-f0-9-]{36}$/,
  );
  assert.equal(input.proof.evidenceMode, "bypass");
  assert.deepEqual(input.proof.bypassReasons, reasons);
  assert.equal(input.proof.build.artifactSha256, "a".repeat(64));
  assert.deepEqual(input.proof.stage, { skipped: true, reason: BYPASS_STAGE_REASON });
  assert.equal(input.proof.business, null);
  assert.equal(input.proof.check, null);
  assert.equal(input.proof.floorEvidenceSha256, null);
  assert.equal(input.proof.trees.head, tree);
  assert.equal(input.proof.trees.merge, tree);
});

test("bypass evidence is honest: no pass-shaped stage, gate check or synthetic floor digest", async () => {
  const f = fixture();
  await release.manualRelease({
    ...f.options,
    bypass: true,
    buildArtifact: () => "a".repeat(64),
    bypassReasons: ["operator explicitly passed --bypass"],
  });
  const proof = f.calls.find((c) => c[0] === "deploy")?.[1].proof;
  const serialized = JSON.stringify(proof);
  assert.ok(!serialized.includes('"status":0'), "bypass evidence must not contain pass-shaped status:0");
  assert.ok(
    !serialized.includes(digest("user-approved-gate-bypass")),
    "bypass evidence must not contain the synthetic gate-bypass digest",
  );
  for (const forbidden of ['"mocked"', '"remoteBindings"', '"local-remote"', '"user-approved-gate-bypass"'])
    assert.ok(!serialized.includes(forbidden), `bypass evidence must not contain ${forbidden}`);
  assert.equal(proof.stage.mode, undefined);
  assert.equal(proof.stage.build, undefined);
  assert.equal(proof.stage.check, undefined);
  assert.equal(proof.stage.business, undefined);
});

test("strict release rejects honest or legacy bypass-shaped evidence", async () => {
  const honest = {
    number: 279,
    evidenceMode: "bypass",
    bypassReasons: [],
    mainSha: sha,
    pr: { state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main", headRefOid: head },
    trees: { head: tree, merge: tree },
    local: { sha: head, statuses: [] },
    build: { artifactSha256: "a".repeat(64) },
    stage: { skipped: true, reason: BYPASS_STAGE_REASON },
    business: null,
    check: null,
    floorEvidenceSha256: null,
  };
  for (const [name, evidence] of [
    ["honest bypass", honest],
    ["legacy bypass", { ...proof(), evidenceMode: "bypass" }],
  ]) {
    const f = fixture({ evidence });
    await assert.rejects(release.manualRelease(f.options), /Release blocked/, name);
    assert.ok(!f.calls.some((c) => c[0] === "deploy"), name);
  }
});

test("bypass release still requires a merged PR, matching tree and artifact hash", async () => {
  const missingPr = fixture();
  const missingPrApi = missingPr.options.api;
  missingPr.options.api = (path) => (path.includes("/pulls?") ? [] : missingPrApi(path));
  await assert.rejects(
    release.manualRelease({ ...missingPr.options, bypass: true, buildArtifact: () => "a".repeat(64) }),
    /merged PR/,
  );
  const missingArtifact = fixture();
  await assert.rejects(release.manualRelease({ ...missingArtifact.options, bypass: true }), /artifact hash/);
  assert.ok(!missingArtifact.calls.some((c) => c[0] === "deploy"));
  const wrongTree = fixture();
  const wrongTreeApi = wrongTree.options.api;
  wrongTree.options.api = (path) =>
    path.endsWith(`/git/commits/${sha}`) ? { sha, tree: { sha: head } } : wrongTreeApi(path);
  await assert.rejects(
    release.manualRelease({
      ...wrongTree.options,
      bypass: true,
      buildArtifact: () => assert.fail("built with a mismatched main merge tree"),
    }),
    /tree differs/,
  );
  assert.ok(!wrongTree.calls.some((c) => c[0] === "deploy"));

  const threeWay = fixture();
  const threeWayApi = threeWay.options.api;
  threeWay.options.api = (path) =>
    path.endsWith(`/git/commits/${head}`) ? { sha: head, tree: { sha: "0".repeat(40) } } : threeWayApi(path);
  await release.manualRelease({
    ...threeWay.options,
    bypass: true,
    buildArtifact: () => "b".repeat(64),
  });
  const threeWayDeploy = threeWay.calls.find((c) => c[0] === "deploy");
  assert.equal(threeWayDeploy?.[1].proof.evidenceMode, "bypass");
  assert.equal(threeWayDeploy?.[1].proof.trees.head, "0".repeat(40));
  assert.equal(threeWayDeploy?.[1].proof.trees.merge, tree);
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

test("bypass resolves the merged PR and trees before starting the build", async () => {
  const f = fixture();
  const api = f.options.api;
  const events = [];
  await release.manualRelease({
    ...f.options,
    bypass: true,
    api: (path) => {
      events.push(path);
      return api(path);
    },
    buildArtifact: () => {
      events.push("build");
      return "a".repeat(64);
    },
  });
  assert.ok(events.findIndex((event) => event.includes("/pulls?")) < events.indexOf("build"));
  assert.ok(events.findIndex((event) => event.endsWith(`/git/commits/${head}`)) < events.indexOf("build"));
  assert.ok(events.findIndex((event) => event.endsWith(`/git/commits/${sha}`)) < events.indexOf("build"));
  assert.ok(events.slice(events.indexOf("build") + 1).some((event) => event.endsWith("/git/ref/heads/main")));
});

test("bypass skips build on failed PR reads and blocks a main advance after building", async () => {
  const failedPr = fixture();
  const api = failedPr.options.api;
  await assert.rejects(
    release.manualRelease({
      ...failedPr.options,
      bypass: true,
      api: (path) => {
        if (path.includes("/pulls?")) throw new Error("transport unavailable");
        return api(path);
      },
      buildArtifact: () => assert.fail("built without PR evidence"),
    }),
    /transport unavailable/,
  );
  const changed = fixture();
  let built = false;
  await assert.rejects(
    release.manualRelease({
      ...changed.options,
      bypass: true,
      api: (path) =>
        built && path.endsWith("/git/ref/heads/main") ? { object: { sha: head } } : changed.options.api(path),
      buildArtifact: () => {
        built = true;
        return "a".repeat(64);
      },
    }),
    /remote main/,
  );
  assert.equal(built, true);
  assert.ok(!changed.calls.some(([operation]) => operation === "deploy"));
});

test("bypass resolves long-lived merged PRs via updated sort and commit-pulls fallback", async () => {
  const f = fixture();
  const baseApi = f.options.api;
  const queried = [];
  const result = await release.manualRelease({
    ...f.options,
    bypass: true,
    api: (path) => {
      queried.push(path);
      if (path.includes("/pulls?state=closed")) return [];
      if (path.includes(`/commits/${sha}/pulls?`))
        return [{ number: 1815, merged_at: "2026-12-24T02:26:00Z", merge_commit_sha: sha, head: { sha: head } }];
      return baseApi(path);
    },
    buildArtifact: () => "a".repeat(64),
  });
  assert.equal(result.releaseId, releaseId);
  assert.ok(
    queried.some((path) => path.includes("sort=updated&direction=desc")),
    "expected closed PR lookup to sort by updated desc",
  );
  assert.ok(
    queried.some((path) => path.includes(`/commits/${sha}/pulls?`)),
    "expected fallback to commit-associated PR lookup",
  );
  const input = f.calls.find((c) => c[0] === "deploy")?.[1];
  assert.equal(input?.identity.prNumber, 1815);
});

test("bypass rejects a different local checkout after building", async () => {
  const changed = fixture();
  let built = false;
  await assert.rejects(
    release.manualRelease({
      ...changed.options,
      bypass: true,
      invoke: (cmd, args) =>
        built && args[0] === "rev-parse" && args[1] === "HEAD"
          ? { status: 0, stdout: head }
          : changed.options.invoke(cmd, args),
      buildArtifact: () => {
        built = true;
        return "a".repeat(64);
      },
    }),
    /checkout changed during build/,
  );
  assert.equal(built, true);
  assert.ok(!changed.calls.some(([operation]) => operation === "deploy"));
});
