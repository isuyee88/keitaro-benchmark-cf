import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";
import { qaArtifactSha256 } from "./landing-qa-evidence.mjs";

const archive = await import("./landing-qa-archive.mjs").catch(() => ({}));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const head = "a".repeat(40),
  tree = "b".repeat(40),
  sha = "c".repeat(40);
const releaseId = "11111111-1111-4111-8111-111111111111";
const versionId = "22222222-2222-4222-8222-222222222222";
const deploymentId = "33333333-3333-4333-8333-333333333333";
const checks = [
  "actual-version-health",
  "admin-auth-rejected",
  "sqlite-authenticated-read",
  "receiver-auth-rejected",
  "receiver-authenticated-missing-run",
];
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "landing-qa-archive-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const common = join(root, "git-common");
  const directory = join(common, "local-qa-releases", releaseId);
  const artifact = join(root, ".gstack", "landing-qa-artifact");
  mkdirSync(artifact, { recursive: true });
  const config = {
    name: "keitaro-landing-qa",
    main: "worker.js",
    compatibility_date: "2026-11-10",
    workers_dev: false,
    preview_urls: false,
    logpush: false,
    observability: {
      enabled: false,
      redact_query_string: true,
      logs: { enabled: false, invocation_logs: false },
      traces: { enabled: false },
      issues: { enabled: false },
    },
    limits: { cpu_ms: 50 },
    version_metadata: { binding: "CF_VERSION_METADATA" },
    routes: [{ pattern: "landing-qa.isuyee.com", custom_domain: true }],
    secrets: { required: ["QA_ADMIN_TOKEN", "QA_RECEIVER_TOKEN"] },
    durable_objects: { bindings: [{ name: "QA_JOURNAL", class_name: "LandingQaJournal" }] },
    migrations: [{ tag: "landing-qa-v1", new_sqlite_classes: ["LandingQaJournal"] }],
  };
  write(join(artifact, "wrangler.json"), config);
  writeFileSync(
    join(artifact, "worker.js"),
    "export class LandingQaJournal {}\nexport default { fetch() { return new Response('qa'); } };\n",
  );
  const verifier = join(root, "qa", "landing-receiver", "verify-local.mjs");
  mkdirSync(join(root, "qa", "landing-receiver"), { recursive: true });
  writeFileSync(verifier, "// fixed local workerd and browser verifier\n");
  const toolchain = { node: process.version, wrangler: "4.50.0" };
  mkdirSync(join(root, "node_modules", "wrangler"), { recursive: true });
  write(join(root, "node_modules", "wrangler", "package.json"), { name: "wrangler", version: toolchain.wrangler });
  const business = {
    kind: "landing-qa-local",
    environment: "local-workerd",
    sourceTree: tree,
    trackerChainTested: false,
    cloudflareJsdTested: false,
    remoteBindings: false,
    mocked: false,
    artifactSha256: hash(readFileSync(join(artifact, "worker.js"))),
    artifactConfigSha256: hash(readFileSync(join(artifact, "wrangler.json"))),
    checks: [
      {
        name: "fixed-config-and-artifact",
        status: 0,
        logsDisabled: true,
        fixedSqliteObjects: 1,
        artifactSha256: hash(readFileSync(join(artifact, "worker.js"))),
      },
      { name: "workerd-sqlite", status: 0, realSqlite: true, survivedEviction: true },
      { name: "browser-navigation", status: 0, chromium: true, noTrackerRequests: true },
    ],
  };
  const receipt = { version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) };
  const stage = {
    version: 1,
    kind: "landing-qa-local",
    head,
    tree,
    toolchain,
    build: { status: 0, artifactSha256: qaArtifactSha256(root) },
    check: { path: "qa/landing-receiver/verify-local.mjs", sha256: hash(readFileSync(verifier)) },
    business: { ...business, evidenceSha256: hash(JSON.stringify(business, null, 2) + "\n") },
  };
  const receiptDir = join(common, "local-release-evidence", head);
  const stageDir = join(common, "local-qa-release-evidence", head);
  mkdirSync(receiptDir, { recursive: true });
  mkdirSync(stageDir, { recursive: true });
  mkdirSync(directory, { recursive: true });
  write(join(receiptDir, "preflight.json"), receipt);
  write(join(stageDir, "stage.json"), stage);
  write(join(stageDir, "business.json"), business);
  cpSync(artifact, join(directory, "artifact"), { recursive: true });
  const message = `commit=${sha} source=local-qa pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/334 release=${releaseId}`;
  const current = {
    exists: true,
    migrationTag: "landing-qa-v1",
    namespaceId: "d".repeat(32),
    deploymentId,
    versionId,
    versionTag: `gh-${sha}`,
    versionMessage: message,
  };
  const proof = {
    number: 334,
    mainSha: sha,
    pr: { state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main", headRefOid: head },
    local: { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
    trees: { head: tree, merge: tree },
    receipt,
    stage,
    business,
  };
  const release = {
    kind: "landing-qa-release",
    status: "success",
    sha,
    tree,
    prNumber: 334,
    releaseId,
    message,
    ...current,
  };
  const verification = { status: "all-passed", versionId, checks, trackerChainTested: false };
  write(join(directory, "release.json"), release);
  write(join(directory, "cloudflare.json"), current);
  write(join(directory, "verification.json"), verification);
  return { root, common, directory, artifact, verifier, receiptDir, stageDir, proof, current, release, verification };
}

function accepted(t) {
  const f = fixture(t);
  archive.writeQaArchiveProof(f.directory, f.proof, f.root);
  return f;
}
function saveSourceBusiness(f) {
  const value = JSON.stringify(f.proof.business, null, 2) + "\n";
  f.proof.stage.business = { ...f.proof.business, evidenceSha256: hash(value) };
  writeFileSync(join(f.stageDir, "business.json"), value);
  write(join(f.stageDir, "stage.json"), f.proof.stage);
}
function rebindManifest(f) {
  const path = join(f.directory, "evidence.json"),
    manifest = json(path);
  manifest.files = manifest.files.map((file) => {
    const value = readFileSync(join(f.directory, file.path));
    return { path: file.path, bytes: value.length, sha256: hash(value) };
  });
  write(path, manifest);
}

test("archive writer freezes raw receipts, checker and exact artifact provenance", (t) => {
  const f = accepted(t);
  assert.deepEqual(
    readFileSync(join(f.directory, "proof", "stage.json")),
    readFileSync(join(f.stageDir, "stage.json")),
  );
  assert.deepEqual(
    readFileSync(join(f.directory, "proof", "business.json")),
    readFileSync(join(f.stageDir, "business.json")),
  );
  assert.deepEqual(
    readFileSync(join(f.directory, "proof", "preflight.json")),
    readFileSync(join(f.receiptDir, "preflight.json")),
  );
  assert.deepEqual(readFileSync(join(f.directory, "proof", "verify-local.mjs")), readFileSync(f.verifier));
  assert.equal(json(join(f.directory, "evidence.json")).artifactSha256, f.proof.stage.build.artifactSha256);
  assert.deepEqual(archive.readQaAcceptedArchive(f.common, f.current), { ...f.current, accepted: true });
});

test("archive accepts a bundled local class and default handler exported through aliases", (t) => {
  const f = fixture(t);
  const worker =
    "var Journal = class {}; var handler = { fetch() { return new Response('qa'); } }; export { Journal as LandingQaJournal, handler as default };\n";
  writeFileSync(join(f.artifact, "worker.js"), worker);
  writeFileSync(join(f.directory, "artifact/worker.js"), worker);
  f.proof.business.artifactSha256 = hash(worker);
  f.proof.business.checks[0].artifactSha256 = hash(worker);
  f.proof.stage.build.artifactSha256 = qaArtifactSha256(f.root);
  saveSourceBusiness(f);
  archive.writeQaArchiveProof(f.directory, f.proof, f.root);
  assert.deepEqual(archive.readQaAcceptedArchive(f.common, f.current), { ...f.current, accepted: true });
});

test("writer is immutable and refuses to replace existing proof", (t) => {
  const f = accepted(t);
  const bytes = readFileSync(join(f.directory, "evidence.json"));
  assert.throws(() => archive.writeQaArchiveProof(f.directory, f.proof, f.root));
  assert.deepEqual(readFileSync(join(f.directory, "evidence.json")), bytes);
});

test("archive-only proof remains readable for a failed release without accepting that release", (t) => {
  const f = accepted(t);
  write(join(f.directory, "release.json"), { ...f.release, status: "failure" });
  const proof = archive.readQaArchiveProof(f.directory);
  assert.equal(proof.mergeSha, sha);
  assert.equal(proof.head, head);
  assert.equal(proof.pr, 334);
  assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
});

for (const [name, mutate] of [
  [
    "bundle hash replaced with combined artifact hash",
    (v, f) => {
      v.artifactSha256 = f.proof.stage.build.artifactSha256;
    },
  ],
  [
    "configuration hash replaced with bundle hash",
    (v) => {
      v.artifactConfigSha256 = v.artifactSha256;
    },
  ],
  [
    "missing bundle hash",
    (v) => {
      delete v.artifactSha256;
    },
  ],
  [
    "missing configuration hash",
    (v) => {
      delete v.artifactConfigSha256;
    },
  ],
  [
    "missing both artifact hashes",
    (v) => {
      delete v.artifactSha256;
      delete v.artifactConfigSha256;
    },
  ],
  [
    "Cloudflare JSD claim",
    (v) => {
      v.cloudflareJsdTested = true;
    },
  ],
  [
    "raw credentials in business evidence",
    (v) => {
      v.authorization = "private bearer value";
    },
  ],
])
  test("writer validates actual verifier shape: " + name, (t) => {
    const f = fixture(t);
    mutate(f.proof.business, f);
    saveSourceBusiness(f);
    assert.throws(() => archive.writeQaArchiveProof(f.directory, f.proof, f.root));
  });

test("semantic validation rejects forged mock evidence even after every local manifest hash is recomputed", (t) => {
  const f = accepted(t),
    businessPath = join(f.directory, "proof/business.json"),
    stagePath = join(f.directory, "proof/stage.json");
  const business = { ...json(businessPath), mocked: true };
  write(businessPath, business);
  const stage = json(stagePath);
  stage.business = { ...business, evidenceSha256: hash(readFileSync(businessPath)) };
  write(stagePath, stage);
  rebindManifest(f);
  assert.throws(() => archive.readQaArchiveProof(f.directory));
});

test("semantic validation rejects a forged successful status with the wrong PR head after hash recomputation", (t) => {
  const f = accepted(t),
    path = join(f.directory, "proof/provenance.json"),
    value = json(path);
  value.local.sha = "e".repeat(40);
  write(path, value);
  rebindManifest(f);
  assert.throws(() => archive.readQaArchiveProof(f.directory));
});

test("semantic validation binds the local verifier's individual config digest after hash recomputation", (t) => {
  const f = accepted(t),
    businessPath = join(f.directory, "proof/business.json"),
    stagePath = join(f.directory, "proof/stage.json");
  const business = { ...json(businessPath), artifactConfigSha256: "e".repeat(64) };
  write(businessPath, business);
  const stage = json(stagePath);
  stage.business = { ...business, evidenceSha256: hash(readFileSync(businessPath)) };
  write(stagePath, stage);
  rebindManifest(f);
  assert.throws(() => archive.readQaArchiveProof(f.directory));
});

for (const [name, mutate] of [
  [
    "open PR",
    (f) => {
      f.proof.pr.state = "OPEN";
    },
  ],
  [
    "wrong PR number",
    (f) => {
      f.proof.number = 0;
    },
  ],
  [
    "different merge tree",
    (f) => {
      f.proof.trees.merge = "e".repeat(40);
    },
  ],
  [
    "missing successful local status",
    (f) => {
      f.proof.local.statuses = [];
    },
  ],
  [
    "different stage proof",
    (f) => {
      f.proof.stage = { ...f.proof.stage, head: "e".repeat(40) };
    },
  ],
  [
    "changed raw preflight",
    (f) => {
      write(join(f.receiptDir, "preflight.json"), { ...f.proof.receipt, tree: "e".repeat(40) });
    },
  ],
  [
    "changed raw business",
    (f) => {
      write(join(f.stageDir, "business.json"), { ...f.proof.business, mocked: true });
    },
  ],
  [
    "changed checker",
    (f) => {
      writeFileSync(f.verifier, "// changed\n");
    },
  ],
  [
    "changed upload artifact",
    (f) => {
      writeFileSync(join(f.directory, "artifact", "worker.js"), "// changed\n");
    },
  ],
  [
    "extra upload artifact",
    (f) => {
      writeFileSync(join(f.directory, "artifact", "secret.json"), "{}");
    },
  ],
])
  test("writer rejects " + name, (t) => {
    const f = fixture(t);
    mutate(f);
    assert.throws(() => archive.writeQaArchiveProof(f.directory, f.proof, f.root));
  });

for (const path of [
  "evidence.json",
  "proof/preflight.json",
  "proof/stage.json",
  "proof/business.json",
  "proof/verify-local.mjs",
  "proof/provenance.json",
  "artifact/worker.js",
  "artifact/wrangler.json",
]) {
  test("accepted reader rejects changed bytes in " + path, (t) => {
    const f = accepted(t);
    writeFileSync(join(f.directory, path), readFileSync(join(f.directory, path)) + "\n");
    assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
  });
  test("accepted reader rejects missing " + path, (t) => {
    const f = accepted(t);
    rmSync(join(f.directory, path));
    assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
  });
}

for (const [name, mutate] of [
  ["failure release", (f) => write(join(f.directory, "release.json"), { ...f.release, status: "failure" })],
  ["wrong release PR", (f) => write(join(f.directory, "release.json"), { ...f.release, prNumber: 335 })],
  ["wrong release tree", (f) => write(join(f.directory, "release.json"), { ...f.release, tree: "e".repeat(40) })],
  [
    "wrong release head provenance",
    (f) => write(join(f.directory, "release.json"), { ...f.release, sha: "e".repeat(40) }),
  ],
  [
    "missing authentication verification",
    (f) => write(join(f.directory, "verification.json"), { ...f.verification, checks: checks.slice(0, 4) }),
  ],
  [
    "duplicate authentication verification",
    (f) =>
      write(join(f.directory, "verification.json"), { ...f.verification, checks: [...checks.slice(0, 4), checks[0]] }),
  ],
  [
    "unverified version",
    (f) => write(join(f.directory, "verification.json"), { ...f.verification, versionId: releaseId }),
  ],
  [
    "tracker claim",
    (f) => write(join(f.directory, "verification.json"), { ...f.verification, trackerChainTested: true }),
  ],
  [
    "changed cloudflare snapshot",
    (f) => write(join(f.directory, "cloudflare.json"), { ...f.current, namespaceId: "e".repeat(32) }),
  ],
  ["extra artifact", (f) => writeFileSync(join(f.directory, "artifact", "private.json"), "{}")],
])
  test("accepted reader rejects " + name, (t) => {
    const f = accepted(t);
    mutate(f);
    assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
  });

for (const key of ["namespaceId", "migrationTag", "versionId", "versionTag", "versionMessage"])
  test("base rejects changed current " + key, (t) => {
    const f = accepted(t);
    assert.throws(() => archive.qaAcceptedArchiveBase(f.common, { ...f.current, [key]: "changed" }));
  });

test("same-version new deployment cannot become accepted without a separately verified restoration chain", (t) => {
  const f = accepted(t);
  const current = { ...f.current, deploymentId: "44444444-4444-4444-8444-444444444444" };
  assert.throws(() => archive.readQaAcceptedArchive(f.common, current));
  const base = archive.qaAcceptedArchiveBase(f.common, current);
  assert.equal(base.deploymentId, f.current.deploymentId);
  assert.equal(base.accepted, true);
  assert.notEqual(base.deploymentId, current.deploymentId);
});

for (const target of ["proof", "artifact", "proof/stage.json", "artifact/worker.js"])
  test("reader rejects a symlink at " + target, (t) => {
    const f = accepted(t);
    const path = join(f.directory, target),
      destination = path + ".retained";
    cpSync(path, destination, { recursive: true });
    rmSync(path, { recursive: true });
    let linkTarget = destination;
    if (process.platform === "win32" && !["proof", "artifact"].includes(target)) {
      linkTarget += ".directory";
      mkdirSync(linkTarget);
    }
    symlinkSync(
      linkTarget,
      path,
      process.platform === "win32" || ["proof", "artifact"].includes(target) ? "junction" : "file",
    );
    assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
  });
