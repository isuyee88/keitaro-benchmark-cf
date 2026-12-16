import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";

const release = await import("./local-release-evidence.mjs").catch(() => ({}));
const repo = "owner/repo";
const sha = "c".repeat(40),
  head = "a".repeat(40),
  tree = "b".repeat(40),
  hash = "d".repeat(64);
const prefix = `repos/${repo}/`;
const pull = {
  number: 309,
  state: "closed",
  merged: true,
  merged_at: "2026-11-13T00:00:00Z",
  base: { ref: "main", repo: { full_name: repo } },
  head: { sha: head, repo: { full_name: repo } },
  merge_commit_sha: sha,
};
const preflight = () => ({ version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) });
const stage = () => ({
  version: 1,
  mode: "local-remote",
  head,
  tree,
  build: { status: 0, artifactSha256: hash },
  bundle: { status: 0 },
  check: { sha256: hash },
  business: {
    base: "http://127.0.0.1:8809",
    environment: "remote",
    sourceTree: tree,
    remoteBindings: true,
    mocked: false,
    checks: [{ name: "signed-click-to-postback", status: 0 }],
    evidenceSha256: hash,
  },
});
function fixture(t, overrides = {}, receipts = {}) {
  const root = mkdtempSync(join(tmpdir(), "local-release-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, head));
  const stageReceipt = receipts.stage ?? stage();
  const business = { ...stageReceipt.business };
  delete business.evidenceSha256;
  const report = JSON.stringify(business);
  writeFileSync(join(root, head, "preflight.json"), JSON.stringify(receipts.preflight ?? preflight()));
  writeFileSync(join(root, head, "business.json"), report);
  writeFileSync(
    join(root, head, "stage.json"),
    JSON.stringify({
      ...stageReceipt,
      business: { ...stageReceipt.business, evidenceSha256: createHash("sha256").update(report).digest("hex") },
    }),
  );
  const data = {
    [prefix + "git/ref/heads/main"]: { object: { sha } },
    [prefix + `commits/${sha}/pulls?per_page=100`]: [[pull]],
    [prefix + "pulls/309"]: pull,
    [prefix + `commits/${head}/status?per_page=100`]: [
      { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
    ],
    [prefix + `git/commits/${head}`]: { sha: head, tree: { sha: tree } },
    [prefix + `git/commits/${sha}`]: { sha, tree: { sha: tree } },
    ...overrides,
  };
  const calls = [];
  const api = (path, options) => {
    calls.push({ path, options });
    assert.ok(Object.hasOwn(data, path), `Unexpected API ${path}`);
    return structuredClone(data[path]);
  };
  return { api, calls, receiptRoot: root };
}

test("local release reads merged PR and exact archived receipts without any Actions call", (t) => {
  assert.equal(typeof release.readLocalReleaseEvidence, "function", "local evidence reader must exist");
  const f = fixture(t);
  const proof = release.readLocalReleaseEvidence(repo, sha, f);
  assert.equal(release.localReleaseGatePasses(proof, sha), true);
  assert.equal(release.localReleaseGatePasses({ ...proof, evidenceMode: "bypass" }, sha), false);
  assert.equal(proof.number, 309);
  assert.equal(proof.stage.build.artifactSha256, hash);
  assert.equal(
    f.calls.some((c) => /actions\/|check-runs/.test(c.path)),
    false,
  );
  assert.ok(
    f.calls.some((c) => c.path === prefix + "pulls/309"),
    "association must be confirmed by actual PR details",
  );
});

test("historical merged evidence preserves its identity and cannot authorize a new upload", (t) => {
  assert.equal(typeof release.readHistoricalLocalReleaseEvidence, "function");
  const f = fixture(t, { [prefix + "git/ref/heads/main"]: { object: { sha: "f".repeat(40) } } });
  const proof = release.readHistoricalLocalReleaseEvidence(repo, sha, f);
  assert.equal(proof.kind, "historical-merged");
  assert.equal(proof.mergeSha, sha);
  assert.equal(proof.number, 309);
  assert.equal(proof.mainSha, undefined);
  assert.equal(release.localReleaseGatePasses(proof, sha), false);
  assert.ok(!f.calls.some((c) => c.path.endsWith("git/ref/heads/main")));
  assert.throws(() => release.readLocalReleaseEvidence(repo, sha, f), /current remote main/);
});

test("local stage rejects mock, wrong-source, failed, incomplete and ambiguous evidence", () => {
  assert.equal(typeof release.validLocalStage, "function", "stage predicate must exist");
  assert.equal(release.validLocalStage(stage(), head, tree), true);
  assert.equal(release.validLocalStage(null, head, tree), false);
  assert.equal(release.validLocalStage(stage(), "bad", tree), false);
  const changes = [
    (s) => ({ ...s, version: 2 }),
    (s) => ({ ...s, mode: "offline" }),
    (s) => ({ ...s, head: sha }),
    (s) => ({ ...s, tree: sha }),
    (s) => ({ ...s, build: { ...s.build, status: 1 } }),
    (s) => ({ ...s, build: { status: 0, artifactSha256: "bad" } }),
    (s) => ({ ...s, bundle: { status: 1 } }),
    (s) => ({ ...s, business: { ...s.business, mocked: true } }),
    (s) => ({ ...s, business: { ...s.business, remoteBindings: false } }),
    (s) => ({ ...s, business: { ...s.business, environment: "offline" } }),
    (s) => ({ ...s, business: { ...s.business, sourceTree: sha } }),
    (s) => ({ ...s, business: { ...s.business, checks: [] } }),
    (s) => ({ ...s, business: { ...s.business, checks: [{ name: "journey", status: 1 }] } }),
    (s) => ({
      ...s,
      business: {
        ...s.business,
        checks: [
          { name: "journey", status: 0 },
          { name: "journey", status: 0 },
        ],
      },
    }),
    (s) => ({ ...s, business: { ...s.business, base: "https://user:secret@example.com" } }),
    (s) => ({ ...s, business: { ...s.business, base: "https://example.com/?token=secret" } }),
    (s) => ({ ...s, business: { ...s.business, base: "https://example.com" } }),
    (s) => ({ ...s, business: { ...s.business, base: "not a URL" } }),
    (s) => ({ ...s, business: { ...s.business, evidenceSha256: "bad" } }),
  ];
  for (const change of changes) assert.equal(release.validLocalStage(change(stage()), head, tree), false);
});

test("bypass evidence is honest and cannot pass strict stage or release gates", () => {
  assert.equal(typeof release.validBypassProof, "function");
  const honest = () => ({
    number: 309,
    evidenceMode: "bypass",
    bypassReasons: ["operator explicitly passed --bypass"],
    mainSha: sha,
    pr: { state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main", headRefOid: head },
    trees: { head: tree, merge: tree },
    local: { sha: head, statuses: [] },
    build: { artifactSha256: hash },
    stage: { skipped: true, reason: release.BYPASS_STAGE_REASON },
    business: null,
    check: null,
    floorEvidenceSha256: null,
  });
  const proof = honest();
  assert.equal(release.validBypassProof(proof), true);
  assert.equal(release.localReleaseGatePasses(proof, sha), false);
  assert.equal(release.validLocalStage(stage(), head, tree), true);
  assert.equal(release.validLocalStage({ ...stage(), mode: "bypass" }, head, tree), false);
  for (const mutate of [
    (p) => (p.evidenceMode = "strict"),
    (p) => (p.stage.mode = "local-remote"),
    (p) => (p.stage.skipped = false),
    (p) => (p.stage.reason = "user-approved-gate-bypass"),
    (p) =>
      (p.stage.business = {
        mocked: false,
        remoteBindings: true,
        checks: [{ name: "user-approved-gate-bypass", status: 0 }],
      }),
    (p) => (p.stage.check = { sha256: hash }),
    (p) => (p.stage.build = { status: 0, artifactSha256: hash }),
    (p) => (p.business = { mocked: false }),
    (p) => (p.check = { status: 0 }),
    (p) => (p.floorEvidenceSha256 = hash),
    (p) => (p.mocked = false),
    (p) => (p.remoteBindings = true),
    (p) => (p.build.status = 0),
    (p) => (p.trees.merge = "bad"),
    (p) => (p.local.statuses = [{ context: "local/preflight", state: "success" }]),
  ]) {
    const bad = structuredClone(proof);
    mutate(bad);
    assert.equal(release.validBypassProof(bad), false);
  }
  const legacy = {
    ...proof,
    stage: {
      version: 1,
      mode: "local-remote",
      head,
      tree,
      build: { status: 0, artifactSha256: hash },
      bundle: { status: 0 },
      check: { sha256: hash },
      business: { ...stage().business, evidenceSha256: hash },
    },
  };
  assert.equal(release.validBypassProof(legacy), false);
  assert.equal(release.localReleaseGatePasses(legacy, sha), false);
});

test("default archive lives in the Git common directory and malformed status or PR inputs fail closed", (t) => {
  const archive = release.localReceiptRoot();
  assert.equal(isAbsolute(archive), true);
  assert.match(archive, /local-release-evidence$/);
  for (const statuses of [
    null,
    [],
    [{ sha: head, statuses: null }],
    [{ sha, statuses: [] }],
    [
      {
        sha: head,
        statuses: [
          { context: "local/preflight", state: "success" },
          { context: "local/preflight", state: "success" },
        ],
      },
    ],
  ]) {
    const f = fixture(t, { [prefix + `commits/${head}/status?per_page=100`]: statuses });
    assert.throws(() => release.readLocalReleaseEvidence(repo, sha, f), /Release blocked/);
  }
  const wrongTree = fixture(t, { [prefix + `git/commits/${head}`]: { sha: head, tree: { sha: "bad" } } });
  assert.throws(() => release.readLocalReleaseEvidence(repo, sha, wrongTree), /Release blocked/);
  const closed = fixture(t);
  assert.throws(() => release.readLocalPrEvidence(repo, 309, closed), /Release blocked/);
  assert.throws(() => release.readLocalPrEvidence(repo, 0, { api: () => assert.fail("API called") }), /Expected/);
});

test("publication stops on main drift, unmerged PR, tree or status mismatch", (t) => {
  assert.equal(typeof release.readLocalReleaseEvidence, "function");
  const cases = [
    { [prefix + "git/ref/heads/main"]: { object: { sha: head } } },
    { [prefix + "pulls/309"]: { ...pull, merged: false } },
    { [prefix + "pulls/309"]: { ...pull, head: { sha } } },
    { [prefix + `git/commits/${sha}`]: { sha, tree: { sha } } },
    {
      [prefix + `commits/${head}/status?per_page=100`]: [
        { sha: head, statuses: [{ context: "local/preflight", state: "failure" }] },
      ],
    },
  ];
  for (const data of cases) {
    const f = fixture(t, data);
    assert.throws(() => release.readLocalReleaseEvidence(repo, sha, f), /Release blocked/);
  }
});

test("archived local evidence must exist and bind all checks to PR head tree", (t) => {
  assert.equal(typeof release.readLocalReleaseEvidence, "function");
  for (const receipts of [
    { preflight: { ...preflight(), head: sha } },
    { stage: { ...stage(), head: sha } },
    { preflight: { ...preflight(), checks: [] } },
  ]) {
    const f = fixture(t, {}, receipts);
    assert.throws(() => release.readLocalReleaseEvidence(repo, sha, f), /Release blocked/);
  }
  const missing = fixture(t);
  rmSync(join(missing.receiptRoot, head, "stage.json"));
  assert.throws(() => release.readLocalReleaseEvidence(repo, sha, missing), /Release blocked/);
});

test("stage and archived release reject missing or malformed business script hash", (t) => {
  const valid = fixture(t);
  const proof = release.readLocalReleaseEvidence(repo, sha, valid);
  for (const check of [
    undefined,
    null,
    {},
    { sha256: "bad" },
    { sha256: "A".repeat(64) },
    { sha256: "d".repeat(63) },
  ]) {
    const invalid = { ...stage(), check };
    assert.equal(release.validLocalStage(invalid, head, tree), false, "invalid script hash accepted");
    const archived = fixture(t, {}, { stage: invalid });
    assert.throws(() => release.readLocalReleaseEvidence(repo, sha, archived), /Release blocked/);
    assert.equal(release.localReleaseGatePasses({ ...proof, stage: invalid }, sha), false);
  }
});

test("open PR preflight can be inspected but can never authorize a release", (t) => {
  assert.equal(typeof release.readLocalPrEvidence, "function");
  const f = fixture(t, {
    [prefix + "pulls/309"]: { ...pull, state: "open", merged: false, merged_at: null, merge_commit_sha: null },
  });
  const proof = release.readLocalPrEvidence(repo, 309, f);
  assert.equal(proof.pr.state, "OPEN");
  assert.equal(proof.pr.headRefOid, head);
  assert.equal(release.localReleaseGatePasses(proof, sha), false);
});

test("stage digest must identify an existing unmodified business record with matching source fields", (t) => {
  assert.equal(typeof release.readLocalReleaseEvidence, "function");
  const missing = fixture(t);
  rmSync(join(missing.receiptRoot, head, "business.json"));
  assert.throws(() => release.readLocalReleaseEvidence(repo, sha, missing), /Release blocked/);
  const changed = fixture(t);
  writeFileSync(join(changed.receiptRoot, head, "business.json"), "{}");
  assert.throws(() => release.readLocalReleaseEvidence(repo, sha, changed), /Release blocked/);
  const mismatch = fixture(t);
  const wrongBusiness = { ...stage().business, sourceTree: sha };
  delete wrongBusiness.evidenceSha256;
  const report = JSON.stringify(wrongBusiness);
  writeFileSync(join(mismatch.receiptRoot, head, "business.json"), report);
  writeFileSync(
    join(mismatch.receiptRoot, head, "stage.json"),
    JSON.stringify({
      ...stage(),
      business: { ...stage().business, evidenceSha256: createHash("sha256").update(report).digest("hex") },
    }),
  );
  assert.throws(() => release.readLocalReleaseEvidence(repo, sha, mismatch), /Release blocked/);
});

test("duplicate associated PR identity and malformed inputs fail before release", (t) => {
  assert.equal(typeof release.readLocalReleaseEvidence, "function");
  const f = fixture(t, { [prefix + `commits/${sha}/pulls?per_page=100`]: [[pull, pull]] });
  assert.throws(() => release.readLocalReleaseEvidence(repo, sha, f), /duplicate|ambiguous/);
  assert.throws(
    () => release.readLocalReleaseEvidence("../repo", sha, { api: () => assert.fail("API called") }),
    /Expected/,
  );
});

test("local receipt root ignores inherited GIT_DIR redirects", () => {
  const root = mkdtempSync(join(tmpdir(), "local-release-root-"));
  const previous = process.env.GIT_DIR;
  try {
    const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
    assert.equal(spawnSync("git", ["init", "--quiet", root], { env: cleanEnv, windowsHide: true }).status, 0);
    process.env.GIT_DIR = join(root, "elsewhere.git");
    assert.equal(release.localReceiptRoot(root), join(root, ".git", "local-release-evidence"));
  } finally {
    if (previous === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
