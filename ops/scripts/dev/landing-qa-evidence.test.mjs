import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";

const qa = await import("./landing-qa-evidence.mjs").catch(() => ({}));
const repo = "owner/repo";
const mergeSha = "c".repeat(40),
  head = "a".repeat(40),
  tree = "b".repeat(40);
const prefix = `repos/${repo}/`;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const config = (main = "src/worker.ts") => ({
  $schema: "../../node_modules/wrangler/config-schema.json",
  name: "keitaro-landing-qa",
  main,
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
});
const worker =
  "class LandingQaJournal {}\nexport { LandingQaJournal };\nexport default { fetch() { return new Response('qa'); } };\n";
const pull = {
  number: 334,
  state: "closed",
  merged: true,
  merged_at: "2026-11-14T00:00:00Z",
  base: { ref: "main", repo: { full_name: repo } },
  head: { sha: head, repo: { full_name: repo } },
  merge_commit_sha: mergeSha,
};

function fixture(t, changes = {}) {
  const root = mkdtempSync(join(tmpdir(), "landing-qa-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifact = join(root, ".gstack", "landing-qa-artifact");
  mkdirSync(artifact, { recursive: true });
  writeFileSync(join(artifact, "worker.js"), worker);
  writeFileSync(join(artifact, "wrangler.json"), JSON.stringify(config("worker.js")));
  const verifier = join(root, "qa", "landing-receiver", "verify-local.mjs");
  mkdirSync(join(root, "qa", "landing-receiver"), { recursive: true });
  writeFileSync(verifier, "// real local-workerd and browser verifier fixture\n");
  const receiptRoot = join(root, "local-qa-release-evidence"),
    preflightRoot = join(root, "local-release-evidence");
  mkdirSync(join(receiptRoot, head), { recursive: true });
  mkdirSync(join(preflightRoot, head), { recursive: true });
  const installedWrangler = JSON.parse(
    readFileSync(new URL("../../../node_modules/wrangler/package.json", import.meta.url)),
  ).version;
  mkdirSync(join(root, "node_modules", "wrangler"), { recursive: true });
  writeFileSync(
    join(root, "node_modules", "wrangler", "package.json"),
    JSON.stringify({ name: "wrangler", version: installedWrangler }),
  );
  const toolchain = { node: process.version, wrangler: installedWrangler };
  const business = {
    kind: "landing-qa-local",
    trackerChainTested: false,
    environment: "local-workerd",
    sourceTree: tree,
    remoteBindings: false,
    mocked: false,
    checks: [
      { name: "workerd-sqlite", status: 0 },
      { name: "browser-navigation", status: 0 },
    ],
  };
  const businessBytes = JSON.stringify(business);
  const stage = {
    version: 1,
    kind: "landing-qa-local",
    head,
    tree,
    toolchain,
    build: { status: 0, artifactSha256: qa.qaArtifactSha256(root) },
    check: { path: "qa/landing-receiver/verify-local.mjs", sha256: sha256(readFileSync(verifier)) },
    business: { ...business, evidenceSha256: sha256(businessBytes) },
  };
  const receipt = { version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) };
  const stagePath = join(receiptRoot, head, "stage.json"),
    businessPath = join(receiptRoot, head, "business.json");
  const preflightPath = join(preflightRoot, head, "preflight.json");
  writeFileSync(stagePath, JSON.stringify(stage));
  writeFileSync(businessPath, businessBytes);
  writeFileSync(preflightPath, JSON.stringify(receipt));
  const responses = {
    [prefix + "git/ref/heads/main"]: { object: { sha: mergeSha } },
    [prefix + `commits/${mergeSha}/pulls?per_page=100`]: [[pull]],
    [prefix + "pulls/334"]: pull,
    [prefix + `commits/${head}/status?per_page=100`]: [
      { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
    ],
    [prefix + `git/commits/${head}`]: { sha: head, tree: { sha: tree } },
    [prefix + `git/commits/${mergeSha}`]: { sha: mergeSha, tree: { sha: tree } },
    ...changes,
  };
  const calls = [];
  const api = (path, options) => {
    calls.push({ path, options });
    assert.ok(Object.hasOwn(responses, path), "unexpected API " + path);
    return structuredClone(responses[path]);
  };
  return {
    root,
    artifact,
    verifier,
    receiptRoot,
    preflightRoot,
    stage,
    business,
    receipt,
    stagePath,
    businessPath,
    preflightPath,
    api,
    calls,
  };
}

test("QA configuration accepts only the current isolated source or built target", () => {
  assert.equal(typeof qa.validateQaConfig, "function");
  assert.equal(qa.validateQaConfig(config()), true);
  assert.equal(qa.validateQaConfig(config("worker.js")), true);
  assert.equal(qa.QA_WORKER_NAME, "keitaro-landing-qa");
  assert.equal(qa.QA_HOST, "landing-qa.isuyee.com");
});
for (const [name, mutate] of [
  ["tracker name", (v) => (v.name = "keitaro-benchmark-cf")],
  ["tracker domain", (v) => (v.routes[0].pattern = "p.isuyee.com")],
  ["workers.dev enabled", (v) => (v.workers_dev = true)],
  ["preview enabled", (v) => (v.preview_urls = true)],
  ["logpush enabled", (v) => (v.logpush = true)],
  ["logs enabled", (v) => (v.observability.logs.enabled = true)],
  ["traces enabled", (v) => (v.observability.traces.enabled = true)],
  ["issues enabled", (v) => (v.observability.issues.enabled = true)],
  ["query redaction disabled", (v) => (v.observability.redact_query_string = false)],
  ["unknown observation key", (v) => (v.observability.unknown = false)],
  ["unknown top level", (v) => (v.unknown = false)],
  ["env override", (v) => (v.env = {})],
  ["assets", (v) => (v.assets = {})],
  ["vars", (v) => (v.vars = {})],
  ["KV", (v) => (v.kv_namespaces = [])],
  ["D1", (v) => (v.d1_databases = [])],
  ["AE", (v) => (v.analytics_engine_datasets = [])],
  ["cron", (v) => (v.triggers = { crons: [] })],
  ["resources", (v) => (v.resources = {})],
  ["build", (v) => (v.build = {})],
  ["extra route", (v) => v.routes.push(v.routes[0])],
  ["zone injection", (v) => (v.routes[0].zone_id = "tracker")],
  ["script_name DO", (v) => (v.durable_objects.bindings[0].script_name = "tracker")],
  ["wrong DO binding", (v) => (v.durable_objects.bindings[0].name = "TRACKER")],
  ["extra DO binding", (v) => v.durable_objects.bindings.push(v.durable_objects.bindings[0])],
  ["extra migration", (v) => v.migrations.push({ tag: "delete", deleted_classes: ["LandingQaJournal"] })],
  ["extra secret", (v) => v.secrets.required.push("CLOUDFLARE_API_TOKEN")],
  ["duplicate secret", (v) => v.secrets.required.push("QA_ADMIN_TOKEN")],
  ["missing secret", (v) => v.secrets.required.pop()],
  ["wrong version metadata", (v) => (v.version_metadata.binding = "VERSION")],
  ["wrong cpu", (v) => (v.limits.cpu_ms = 500)],
  ["wrong compatibility date", (v) => (v.compatibility_date = "2026-01-01")],
  ["wrong main", (v) => (v.main = "../../src/index.ts")],
])
  test("QA configuration blocks " + name, () => {
    const value = config();
    mutate(value);
    assert.throws(() => qa.validateQaConfig(value), /QA.*blocked/i);
  });

test("artifact digest is deterministic and changes with JavaScript bytes", (t) => {
  const f = fixture(t);
  const original = qa.qaArtifactSha256(f.root);
  assert.match(original, /^[0-9a-f]{64}$/);
  assert.equal(qa.qaArtifactSha256(f.root), original);
  writeFileSync(join(f.artifact, "worker.js"), worker + "\n");
  assert.notEqual(qa.qaArtifactSha256(f.root), original);
});
for (const [name, alter] of [
  ["extra file", (f) => writeFileSync(join(f.artifact, "secret.txt"), "secret")],
  ["source main in build", (f) => writeFileSync(join(f.artifact, "wrangler.json"), JSON.stringify(config()))],
  [
    "wrong built target",
    (f) =>
      writeFileSync(join(f.artifact, "wrangler.json"), JSON.stringify({ ...config("worker.js"), name: "tracker" })),
  ],
  ["empty JS", (f) => writeFileSync(join(f.artifact, "worker.js"), " \n")],
  [
    "comment-only DO export",
    (f) => writeFileSync(join(f.artifact, "worker.js"), "// export { LandingQaJournal };\nexport default {};"),
  ],
  [
    "unbound DO export",
    (f) => writeFileSync(join(f.artifact, "worker.js"), "export { LandingQaJournal }; export default {}; "),
  ],
  [
    "external DO re-export",
    (f) =>
      writeFileSync(
        join(f.artifact, "worker.js"),
        "export { LandingQaJournal } from './external.js';export default {}; ",
      ),
  ],
])
  test("artifact blocks " + name, (t) => {
    const f = fixture(t);
    alter(f);
    assert.throws(() => qa.qaArtifactSha256(f.root), /QA.*blocked/i);
  });
test("artifact blocks symlinked directory", (t) => {
  const f = fixture(t);
  rmSync(f.artifact, { recursive: true });
  const target = join(f.root, "outside");
  mkdirSync(target);
  writeFileSync(join(target, "worker.js"), worker);
  writeFileSync(join(target, "wrangler.json"), JSON.stringify(config("worker.js")));
  symlinkSync(target, f.artifact, "junction");
  assert.throws(() => qa.qaArtifactSha256(f.root), /QA.*blocked/i);
});
test("QA release proves actual main, merged same-tree PR, local status, preflight and separate QA stage", (t) => {
  const f = fixture(t);
  const proof = qa.readQaReleaseEvidence(repo, mergeSha, f);
  assert.equal(proof.number, 334);
  assert.equal(proof.mainSha, mergeSha);
  assert.equal(proof.stage.kind, "landing-qa-local");
  assert.equal(proof.business.remoteBindings, false);
  assert.equal(proof.stage.build.artifactSha256, qa.qaArtifactSha256(f.root));
  assert.equal(
    f.calls.some(({ path }) => /actions\/|check-runs/.test(path)),
    false,
  );
  assert.deepEqual(qa.qaToolchain(f.root), f.stage.toolchain);
});
for (const [name, changes] of [
  ["not current main", { [prefix + "git/ref/heads/main"]: { object: { sha: head } } }],
  ["unmerged detail", { [prefix + "pulls/334"]: { ...pull, merged: false } }],
  ["PR head mismatch", { [prefix + "pulls/334"]: { ...pull, head: { sha: mergeSha } } }],
  [
    "wrong base repository",
    { [prefix + "pulls/334"]: { ...pull, base: { ref: "main", repo: { full_name: "other/repo" } } } },
  ],
  ["merge tree mismatch", { [prefix + `git/commits/${mergeSha}`]: { sha: mergeSha, tree: { sha: mergeSha } } }],
  [
    "pending local status",
    {
      [prefix + `commits/${head}/status?per_page=100`]: [
        { sha: head, statuses: [{ context: "local/preflight", state: "pending" }] },
      ],
    },
  ],
  [
    "wrong status SHA",
    {
      [prefix + `commits/${head}/status?per_page=100`]: [
        { sha: mergeSha, statuses: [{ context: "local/preflight", state: "success" }] },
      ],
    },
  ],
])
  test("QA release blocks " + name, (t) => {
    const f = fixture(t, changes);
    assert.throws(() => qa.readQaReleaseEvidence(repo, mergeSha, f), /blocked/i);
  });
for (const [name, mutate] of [
  ["wrong kind", (s) => (s.kind = "local-remote")],
  ["mock stage", (s) => (s.business.mocked = true)],
  ["remote bindings", (s) => (s.business.remoteBindings = true)],
  ["wrong source tree", (s) => (s.business.sourceTree = mergeSha)],
  ["pending check", (s) => (s.business.checks[0].status = "pending")],
  ["missing browser", (s) => s.business.checks.pop()],
  ["duplicate check", (s) => (s.business.checks[1] = { ...s.business.checks[0] })],
  ["wrong check path", (s) => (s.check.path = "some-other-test.mjs")],
  ["failed build", (s) => (s.build.status = 1)],
  ["invalid artifact hash", (s) => (s.build.artifactSha256 = "bad")],
  ["wrong environment", (s) => (s.business.environment = "remote")],
  ["missing toolchain", (s) => delete s.toolchain],
  ["wrong Node toolchain", (s) => (s.toolchain.node = "v0.0.0")],
  ["wrong Wrangler toolchain", (s) => (s.toolchain.wrangler = "0.0.0")],
  ["missing business kind", (s) => delete s.business.kind],
  ["tracker chain claim", (s) => (s.business.trackerChainTested = true)],
  ["missing tracker boundary", (s) => delete s.business.trackerChainTested],
])
  test("QA stage rejects " + name, (t) => {
    const f = fixture(t);
    mutate(f.stage);
    assert.equal(qa.validQaStage(f.stage, head, tree), false);
  });
test("QA stage accepts extra unique successful checks without losing required checks", (t) => {
  const f = fixture(t);
  f.stage.business.checks.push({ name: "boundaries", status: 0 });
  assert.equal(qa.validQaStage(f.stage, head, tree), true);
});
for (const [name, alter] of [
  ["changed artifact", (f) => writeFileSync(join(f.artifact, "worker.js"), worker + "\n")],
  ["changed verifier", (f) => writeFileSync(f.verifier, "// changed verifier\n")],
  ["tampered business", (f) => writeFileSync(f.businessPath, "{}")],
  ["wrong preflight head", (f) => writeFileSync(f.preflightPath, JSON.stringify({ ...f.receipt, head: mergeSha }))],
  ["missing preflight", (f) => rmSync(f.preflightPath)],
  [
    "tracker stage masquerading",
    (f) => writeFileSync(f.stagePath, JSON.stringify({ ...f.stage, kind: "local-remote" })),
  ],
  [
    "local toolchain drift",
    (f) =>
      writeFileSync(
        join(f.root, "node_modules", "wrangler", "package.json"),
        JSON.stringify({ name: "wrangler", version: "0.0.0" }),
      ),
  ],
])
  test("QA release blocks " + name, (t) => {
    const f = fixture(t);
    alter(f);
    assert.throws(() => qa.readQaReleaseEvidence(repo, mergeSha, f), /QA.*blocked/i);
  });
test("QA release checks business semantic fields even if its byte hash is updated", (t) => {
  const f = fixture(t);
  const bytes = JSON.stringify({ ...f.business, mocked: true });
  writeFileSync(f.businessPath, bytes);
  writeFileSync(
    f.stagePath,
    JSON.stringify({ ...f.stage, business: { ...f.stage.business, evidenceSha256: sha256(bytes) } }),
  );
  assert.throws(() => qa.readQaReleaseEvidence(repo, mergeSha, f), /QA.*blocked/i);
});
test("QA release rejects changed business tracker boundary even with a matching new hash", (t) => {
  const f = fixture(t);
  const bytes = JSON.stringify({ ...f.business, trackerChainTested: true });
  writeFileSync(f.businessPath, bytes);
  writeFileSync(
    f.stagePath,
    JSON.stringify({ ...f.stage, business: { ...f.stage.business, evidenceSha256: sha256(bytes) } }),
  );
  assert.throws(() => qa.readQaReleaseEvidence(repo, mergeSha, f), /QA.*blocked/i);
});
test("open QA PR evidence is review-only and cannot stand in for merged release evidence", (t) => {
  const f = fixture(t, {
    [prefix + "pulls/334"]: { ...pull, state: "open", merged: false, merged_at: null, merge_commit_sha: null },
  });
  const proof = qa.readQaPrEvidence(repo, 334, f);
  assert.equal(proof.pr.state, "OPEN");
  assert.equal(proof.pr.headRefOid, head);
  assert.throws(() => qa.readQaReleaseEvidence(repo, mergeSha, f), /blocked/i);
});
