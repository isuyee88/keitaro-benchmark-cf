import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";
import { qaArtifactSha256 } from "./landing-qa-evidence.mjs";
import { createQaReleaseIo } from "./landing-qa-release.mjs";

const confirmation = await import("./landing-qa-confirm.mjs").catch(() => ({}));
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

const confirmationId = "44444444-4444-4444-8444-444444444444";
const account = "1".repeat(32);
const zone = "2".repeat(32);
const resources = {
  zone: { id: zone, name: "isuyee.com", status: "active", account: { id: account }, development_mode: 0 },
  domains: [
    { hostname: "landing-qa.isuyee.com", service: "keitaro-landing-qa", environment: "production", zone_id: zone },
  ],
  dns: [],
  serviceExists: true,
};
function failedFirst(t) {
  const f = fixture(t);
  archive.writeQaArchiveProof(f.directory, f.proof, f.root);
  rmSync(join(f.directory, "verification.json"));
  const failure = Object.fromEntries(Object.entries(f.release).filter(([key]) => !Object.hasOwn(f.current, key)));
  write(join(f.directory, "release.json"), {
    ...failure,
    status: "failure",
    failedStep: "verify",
    uploadAttempted: true,
    recovery: { action: "forward", reason: "Initial SQLite DO creation cannot be undone; preserve resources" },
    errorCode: "QA_RELEASE_FAILED",
  });
  write(join(f.directory, "before.json"), {
    state: { exists: false },
    resources: { ...resources, domains: [], serviceExists: false },
  });
  write(join(f.directory, "upload.json"), { completed: true, outputSha256: "9".repeat(64) });
  write(join(f.directory, "reconciliation.json"), f.current);
  return f;
}
function executorIo() {
  const calls = [],
    writes = [];
  const stable = { source: "s", archive: "a", secrets: "c" };
  const io = Object.fromEntries(
    ["acquireLock", "releaseLock", "prerequisites", "assertNoConfirmation"].map((name) => [
      name,
      async () => {
        calls.push(name);
      },
    ]),
  );
  io.capture = async () => {
    calls.push("capture");
    return stable;
  };
  io.snapshot = async () => {
    calls.push("snapshot");
    return { state: { exists: true }, resources: {} };
  };
  io.verify = async () => {
    calls.push("verify");
    return { status: "all-passed", checks, trackerChainTested: false };
  };
  io.writeSuccess = async (value) => {
    calls.push("writeSuccess");
    writes.push(value);
    return value;
  };
  io.writeFailure = async (value) => {
    calls.push("writeFailure");
    writes.push(value);
  };
  return { io, calls, writes };
}
test("confirmation executes the complete verifier between stable evidence/resource snapshots", async () => {
  assert.equal(typeof confirmation.executeQaConfirmation, "function");
  const f = executorIo();
  await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
  assert.deepEqual(f.calls, [
    "acquireLock",
    "prerequisites",
    "assertNoConfirmation",
    "capture",
    "snapshot",
    "verify",
    "snapshot",
    "capture",
    "assertNoConfirmation",
    "writeSuccess",
    "releaseLock",
  ]);
  assert.equal(f.writes[0].status, "success");
});
for (const stage of ["prerequisites", "assertNoConfirmation", "capture", "snapshot", "verify", "writeSuccess"])
  test("confirmation fails closed at " + stage, async () => {
    const f = executorIo();
    f.io[stage] = async () => {
      throw new Error("private token and URL must not be retained");
    };
    await assert.rejects(
      () => confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io),
      /QA_CONFIRMATION_FAILED/,
    );
    assert.equal(f.calls.at(-1), "releaseLock");
    assert.equal(
      f.writes.some((x) => x.status === "success"),
      false,
    );
    assert.equal(JSON.stringify(f.writes).includes("private token"), false);
  });
for (const stage of ["capture", "snapshot"])
  test("confirmation rejects changed " + stage + " after verification", async () => {
    const f = executorIo();
    let n = 0;
    f.io[stage] = async () => ({ changed: ++n });
    await assert.rejects(
      () => confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io),
      /QA_CONFIRMATION_FAILED/,
    );
    assert.equal(
      f.writes.some((x) => x.status === "success"),
      false,
    );
  });
test("first-failure proof cannot become accepted without a separate confirmation", (t) => {
  const f = failedFirst(t);
  assert.equal(typeof archive.readQaFirstFailure, "function");
  const original = archive.readQaFirstFailure(f.common, releaseId);
  assert.deepEqual(original.state, f.current);
  assert.equal(original.proof.artifactSha256, f.proof.stage.build.artifactSha256);
  assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
});
for (const [name, mutate] of [
  [
    "wrong failed step",
    (f) => {
      const v = json(join(f.directory, "release.json"));
      v.failedStep = "upload";
      write(join(f.directory, "release.json"), v);
    },
  ],
  [
    "upload not attempted",
    (f) => {
      const v = json(join(f.directory, "release.json"));
      v.uploadAttempted = false;
      write(join(f.directory, "release.json"), v);
    },
  ],
  [
    "rollback recovery",
    (f) => {
      const v = json(join(f.directory, "release.json"));
      v.recovery.action = "rollback";
      write(join(f.directory, "release.json"), v);
    },
  ],
  ["existing before service", (f) => write(join(f.directory, "before.json"), { state: f.current, resources })],
  ["incomplete upload", (f) => write(join(f.directory, "upload.json"), { completed: false })],
  [
    "changed reconciliation",
    (f) => write(join(f.directory, "reconciliation.json"), { ...f.current, deploymentId: confirmationId }),
  ],
  ["unrelated verification", (f) => write(join(f.directory, "verification.json"), { status: "all-passed" })],
])
  test("first-failure authority rejects " + name, (t) => {
    const f = failedFirst(t);
    mutate(f);
    assert.throws(() => archive.readQaFirstFailure(f.common, releaseId));
  });

async function adapter(t, options = {}) {
  const f = failedFirst(t),
    requests = [],
    commands = [],
    apiCalls = [];
  const put = (path, value) => {
    mkdirSync(dirname(join(f.root, path)), { recursive: true });
    writeFileSync(join(f.root, path), value);
  };
  const inputPaths = [
    ...archive.QA_CONFIRM_INPUTS.filter((path) => path !== "qa/landing-receiver"),
    "qa/landing-receiver/src/worker.ts",
    "qa/landing-receiver/verify-local.mjs",
  ];
  for (const path of inputPaths) if (!existsSync(join(f.root, path))) put(path, "// original QA input\n");
  for (const path of archive.QA_CONFIRM_VALIDATORS)
    put(path, readFileSync(new URL("../../../" + path, import.meta.url)));
  put("ops/scripts/dev/preflight-evidence.mjs", readFileSync(new URL("./preflight-evidence.mjs", import.meta.url)));
  const listing = inputPaths
    .sort()
    .map((path) => {
      const value = readFileSync(join(f.root, path));
      const oid = createHash("sha1").update(`blob ${value.length}\0`).update(value).digest("hex");
      return `100644 blob ${oid}\t${path}`;
    })
    .join("\n");
  const currentSha = "e".repeat(40),
    currentTree = "f".repeat(40);
  const secrets = { QA_ADMIN_TOKEN: "admin_" + "x".repeat(32), QA_RECEIVER_TOKEN: "receiver_" + "y".repeat(32) };
  const secretFile = join(f.root, ".gstack/confirmation.private.json");
  write(secretFile, secrets);
  const env = {
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_TOKEN: "offline-only",
    QA_RELEASE_SECRETS_FILE: secretFile,
    PROXY_URL: "",
    ...options.env,
  };
  let inspectCount = 0,
    edgeCount = 0;
  let remote = f.current;
  const invoke = (command, args) => {
    commands.push({ command, args });
    if (command === "git") {
      let stdout;
      if (args.join(" ") === "rev-parse --git-common-dir") stdout = f.common;
      else if (args[0] === "status") stdout = options.dirty ? " M changed" : "";
      else if (args[0] === "symbolic-ref") return { status: options.detached ? 1 : 0, stdout: "main" };
      else if (args[0] === "check-ignore" || args[0] === "merge-base") stdout = "";
      else if (args.join(" ") === "rev-parse HEAD^{tree}") stdout = currentTree;
      else if (args.join(" ") === "rev-parse refs/remotes/origin/main") stdout = options.trackingMain ?? currentSha;
      else if (args[0] === "rev-parse") stdout = currentSha;
      else if (args[0] === "ls-tree")
        stdout = options.changedInputs && args[3] === "HEAD" ? listing + "\nextra" : listing;
      else throw new Error("Unexpected git read");
      return { status: 0, stdout };
    }
    assert.equal(command, process.execPath);
    if (options.wranglerCache) {
      const config = args[args.indexOf("--config") + 1];
      for (const file of ["worker.js", "wrangler.json"])
        assert.deepEqual(readFileSync(join(dirname(config), file)), readFileSync(join(f.directory, "artifact", file)));
      mkdirSync(join(dirname(config), ".wrangler", "tmp"), { recursive: true });
      writeFileSync(join(dirname(config), ".wrangler", "tmp", "owned-cache"), "offline CLI cache");
      if (options.wranglerFailure) return { status: 1, stdout: "", stderr: "offline read failure" };
    }
    const cmd = args[1];
    if (cmd === "deployments")
      return {
        status: 0,
        stdout: JSON.stringify({
          id: remote.deploymentId,
          versions: [{ version_id: remote.versionId, percentage: options.percentage ?? 100 }],
        }),
      };
    assert.equal(cmd, "versions");
    return {
      status: 0,
      stdout: JSON.stringify({
        id: remote.versionId,
        annotations: { "workers/tag": remote.versionTag, "workers/message": remote.versionMessage },
        resources: {
          bindings: [
            { name: "CF_VERSION_METADATA", type: "version_metadata" },
            { name: "QA_ADMIN_TOKEN", type: "secret_text" },
            {
              name: "QA_JOURNAL",
              type: "durable_object_namespace",
              class_name: "LandingQaJournal",
              namespace_id: remote.namespaceId,
            },
            { name: "QA_RECEIVER_TOKEN", type: "secret_text" },
          ],
        },
      }),
    };
  };
  const api = (path) => {
    apiCalls.push(path);
    if (path.endsWith("/git/ref/heads/main")) return { object: { sha: options.remoteMain ?? currentSha } };
    if (path.endsWith("/pulls/334"))
      return {
        number: 334,
        state: "closed",
        merged: true,
        merge_commit_sha: sha,
        head: { sha: head },
        base: { ref: "main", repo: { full_name: "isuyee88/keitaro-benchmark-cf" } },
      };
    const commit = path.split("/").at(-1);
    assert.ok([head, sha].includes(commit));
    return { sha: commit, tree: { sha: tree } };
  };
  const safeHeaders = {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-type": "application/json",
  };
  const fetchImpl = async (url, request = {}) => {
    const u = new URL(url);
    requests.push({ url, request });
    const response = (body, status = 200, headers = safeHeaders) =>
      new Response(JSON.stringify(body), { status, headers });
    if (u.hostname === "api.cloudflare.com") {
      assert.equal(request.method, "GET");
      if (u.pathname.endsWith("/workers/services/keitaro-landing-qa")) {
        inspectCount++;
        remote = options.remote ? options.remote({ ...f.current }, inspectCount) : f.current;
        return response({
          success: true,
          result: { default_environment: { script: { migration_tag: remote.migrationTag } } },
        });
      }
      const list = (result) =>
        response({
          success: true,
          result,
          result_info: { page: 1, per_page: 100, count: result.length, total_count: result.length, total_pages: 1 },
        });
      if (u.pathname.endsWith("/zones"))
        return list([{ ...resources.zone, ...(options.resourceDrift && inspectCount > 1 ? { paused: true } : {}) }]);
      if (u.pathname.endsWith("/workers/domains")) return list(resources.domains);
      if (u.pathname.endsWith("/dns_records")) return list(resources.dns);
      throw new Error("Unexpected CF path");
    }
    assert.equal(u.hostname, "landing-qa.isuyee.com");
    assert.equal(u.search, "");
    assert.equal(request.headers["user-agent"], "KeitaroLandingQA/1.0");
    assert.equal(request.headers.accept, "application/json");
    edgeCount++;
    options.onEdge?.({ f, secretFile, edgeCount });
    if (options.challenge)
      return new Response("<html>challenge</html>", {
        status: 403,
        headers: { ...safeHeaders, "cf-mitigated": "challenge", "content-type": "text/html" },
      });
    if (options.html)
      return new Response("<html>not json</html>", {
        status: 200,
        headers: { ...safeHeaders, "content-type": "text/html" },
      });
    if (options.redirect) return response({}, 302, { ...safeHeaders, location: "https://example.invalid" });
    if (u.pathname === "/health")
      return response({
        ok: true,
        service: "keitaro-landing-qa",
        protocol: 1,
        version: remote.versionId,
        tag: remote.versionTag,
        execution: "versioned",
      });
    if (u.pathname.startsWith("/admin/runs/"))
      return request.headers.authorization === `Bearer ${secrets.QA_ADMIN_TOKEN}`
        ? response({ error: "run_not_found" }, 404)
        : response({ error: "unauthorized" }, 401);
    assert.ok(u.pathname.startsWith("/receive/qarelease-"));
    const form = new URLSearchParams(request.body);
    if (request.method === "POST") {
      assert.equal(form.get("key"), secrets.QA_RECEIVER_TOKEN);
      return response(
        { error: options.receiverFail ? "unauthorized" : "run_not_found" },
        options.receiverFail ? 401 : 404,
      );
    }
    return response({ error: "unauthorized" }, 401);
  };
  const io = await confirmation.createQaConfirmationIo(
    { releaseId, confirmationId },
    { root: f.root, env, invoke, fetchImpl, api },
  );
  return {
    ...f,
    io,
    requests,
    commands,
    apiCalls,
    secrets,
    secretFile,
    env,
    invoke,
    fetchImpl,
    api,
    put,
    confirmationDirectory: join(f.common, "local-qa-confirmations", confirmationId),
  };
}
test("adapter confirms only the original deployment and leaves the original failure byte-for-byte intact", async (t) => {
  const f = await adapter(t),
    original = archive.readQaFirstFailure(f.common, releaseId);
  const result = await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
  assert.equal(result.kind, "landing-qa-first-upload-confirmation");
  assert.deepEqual(archive.readQaFirstFailure(f.common, releaseId), original);
  assert.equal(json(join(f.directory, "release.json")).status, "failure");
  assert.equal(existsSync(join(f.directory, "verification.json")), false);
  assert.deepEqual(archive.readQaAcceptedArchive(f.common, f.current), { ...f.current, accepted: true });
  assert.equal(f.requests.filter((x) => new URL(x.url).hostname === "landing-qa.isuyee.com").length, 5);
  assert.equal(f.requests.filter((x) => x.request.method === "POST").length, 1);
  assert.deepEqual(
    Object.keys(f.io).sort(),
    [
      "acquireLock",
      "releaseLock",
      "prerequisites",
      "assertNoConfirmation",
      "capture",
      "snapshot",
      "verify",
      "writeSuccess",
      "writeFailure",
    ].sort(),
  );
  assert.equal(JSON.stringify(result).includes(f.secrets.QA_ADMIN_TOKEN), false);
  assert.equal(JSON.stringify(result).includes(f.secrets.QA_RECEIVER_TOKEN), false);
  assert.throws(() => archive.readQaAcceptedArchive(f.common, { ...f.current, deploymentId: confirmationId }));
});
test("adapter confirms a clean detached checkout at exact current main", async (t) => {
  const f = await adapter(t, { detached: true });
  const result = await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
  assert.equal(result.status, "success");
  assert.deepEqual(archive.readQaAcceptedArchive(f.common, f.current), { ...f.current, accepted: true });
});
for (const [name, options] of [
  [
    "changed transitive validator",
    {
      onEdge: ({ f, edgeCount }) => {
        if (edgeCount === 1) writeFileSync(join(f.root, "ops/scripts/dev/preflight-evidence.mjs"), "// changed\n");
      },
    },
  ],
  ["dirty source", { dirty: true }],
  ["detached wrong head", { detached: true, trackingMain: "9".repeat(40) }],
  ["changed QA inputs", { changedInputs: true }],
  ["remote main mismatch", { remoteMain: "9".repeat(40) }],
  ["partial deployment", { percentage: 50 }],
  ["same-version different deployment", { remote: (state) => ({ ...state, deploymentId: confirmationId }) }],
  ["deployment drift", { remote: (state, n) => (n > 1 ? { ...state, deploymentId: confirmationId } : state) }],
  ["resource drift", { resourceDrift: true }],
  ["Cloudflare challenge", { challenge: true }],
  ["HTML200", { html: true }],
  ["redirect", { redirect: true }],
  ["receiver authentication failure", { receiverFail: true }],
  [
    "changed secret",
    {
      onEdge: ({ secretFile, edgeCount }) => {
        if (edgeCount === 1) write(secretFile, { QA_ADMIN_TOKEN: "a".repeat(40), QA_RECEIVER_TOKEN: "b".repeat(40) });
      },
    },
  ],
  [
    "changed original archive",
    {
      onEdge: ({ f, edgeCount }) => {
        if (edgeCount === 1) writeFileSync(join(f.directory, "upload.json"), "{}\n");
      },
    },
  ],
  [
    "changed QA working bytes",
    {
      onEdge: ({ f, edgeCount }) => {
        if (edgeCount === 1) writeFileSync(join(f.root, "qa/landing-receiver/src/worker.ts"), "// changed\n");
      },
    },
  ],
  [
    "changed validator",
    {
      onEdge: ({ f, edgeCount }) => {
        if (edgeCount === 1) writeFileSync(join(f.root, "ops/scripts/dev/landing-qa-confirm.mjs"), "// changed\n");
      },
    },
  ],
])
  test("adapter rejects " + name + " without accepted authority", async (t) => {
    const f = await adapter(t, options);
    await assert.rejects(
      () => confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io),
      /QA_CONFIRMATION_FAILED/,
    );
    assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
    assert.equal(json(join(f.confirmationDirectory, "failure.json")).status, "failure");
    assert.equal(existsSync(join(f.confirmationDirectory, "confirmation.json")), false);
    assert.equal(existsSync(join(f.common, "local-release.lock")), false);
  });

test("lock collision preserves another release owner and creates no confirmation", async (t) => {
  const f = await adapter(t),
    lock = join(f.common, "local-release.lock");
  mkdirSync(lock);
  write(join(lock, "owner.json"), { releaseId: "another-owner" });
  await assert.rejects(() => confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io));
  assert.equal(json(join(lock, "owner.json")).releaseId, "another-owner");
  assert.equal(existsSync(f.confirmationDirectory), false);
  assert.equal(f.requests.length, 0);
});
test("archive collision preserves earlier attempt and releases only the owned lock", async (t) => {
  const f = await adapter(t);
  mkdirSync(f.confirmationDirectory, { recursive: true });
  write(join(f.confirmationDirectory, "retained.json"), { retained: true });
  await assert.rejects(() => confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io));
  assert.equal(json(join(f.confirmationDirectory, "retained.json")).retained, true);
  assert.equal(existsSync(join(f.common, "local-release.lock")), false);
  assert.equal(f.requests.length, 0);
});
test("second confirmation is rejected before further remote verification", async (t) => {
  const f = await adapter(t);
  await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
  const before = f.requests.length,
    secondId = "55555555-5555-4555-8555-555555555555";
  const io = await confirmation.createQaConfirmationIo(
    { releaseId, confirmationId: secondId },
    { root: f.root, env: f.env, invoke: f.invoke, fetchImpl: f.fetchImpl, api: f.api },
  );
  await assert.rejects(
    () => confirmation.executeQaConfirmation({ releaseId, confirmationId: secondId }, io),
    /QA_CONFIRMATION_FAILED/,
  );
  assert.equal(f.requests.length, before);
  assert.equal(archive.readQaAcceptedArchive(f.common, f.current).accepted, true);
});
for (const [name, mutate] of [
  [
    "omitted check",
    (v) => {
      v.verification.checks = v.verification.checks.slice(0, 4);
    },
  ],
  [
    "duplicate check",
    (v) => {
      v.verification.checks[4] = v.verification.checks[0];
    },
  ],
  [
    "tracker chain claim",
    (v) => {
      v.verification.trackerChainTested = true;
    },
  ],
  [
    "same version new deployment",
    (v) => {
      v.after.state.deploymentId = "55555555-5555-4555-8555-555555555555";
    },
  ],
  [
    "resource drift",
    (v) => {
      v.after.resources.zone.id = "f".repeat(32);
    },
  ],
  [
    "wrong original hash",
    (v) => {
      v.original.files[0].sha256 = "0".repeat(64);
    },
  ],
  [
    "wrong artifact",
    (v) => {
      v.original.proof.artifactSha256 = "0".repeat(64);
    },
  ],
  [
    "missing source input",
    (v) => {
      v.context.source.inputs = v.context.source.inputs.filter((x) => x.path !== "package-lock.json");
    },
  ],
  [
    "wrong old checker",
    (v) => {
      v.context.source.inputs.find((x) => x.path === "qa/landing-receiver/verify-local.mjs").sha256 = "0".repeat(64);
    },
  ],
  [
    "extra source path",
    (v) => {
      v.context.source.inputs.push({ path: "../credentials", oid: "a".repeat(40), bytes: 1, sha256: "a".repeat(64) });
    },
  ],
  [
    "wrong validator kind",
    (v) => {
      v.context.validator.kind = "landing-qa-local";
    },
  ],
  [
    "private payload",
    (v) => {
      v.authorization = "private";
    },
  ],
  [
    "wrong confirmation UUID",
    (v) => {
      v.confirmationId = releaseId;
    },
  ],
  [
    "wrong source merge",
    (v) => {
      v.context.source.mergeSha = "0".repeat(40);
    },
  ],
  [
    "bad toolchain",
    (v) => {
      v.context.toolchain.node = "unknown";
    },
  ],
])
  test("confirmation authority rejects " + name, async (t) => {
    const f = await adapter(t);
    await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
    const file = join(f.confirmationDirectory, "confirmation.json"),
      value = json(file);
    mutate(value);
    write(file, value);
    assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
  });
test("duplicate complete confirmation and modified validator bytes are not accepted", async (t) => {
  const f = await adapter(t);
  await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
  const secondId = "55555555-5555-4555-8555-555555555555",
    second = join(f.common, "local-qa-confirmations", secondId);
  cpSync(f.confirmationDirectory, second, { recursive: true });
  const value = json(join(second, "confirmation.json"));
  value.confirmationId = secondId;
  write(join(second, "confirmation.json"), value);
  assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
  rmSync(second, { recursive: true });
  writeFileSync(join(f.confirmationDirectory, "validator/landing-qa-confirm.mjs"), "// forged\n");
  assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
});
test("pending or failure attempts never authorize, and a final record with failure remains rejected", async (t) => {
  const f = await adapter(t);
  await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
  const file = join(f.confirmationDirectory, "confirmation.json"),
    value = readFileSync(file);
  rmSync(file);
  writeFileSync(join(f.confirmationDirectory, "pending.json"), value);
  assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
  rmSync(join(f.confirmationDirectory, "pending.json"));
  writeFileSync(file, value);
  write(join(f.confirmationDirectory, "failure.json"), { status: "failure" });
  assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
});
test("failed new record persistence cannot produce accepted authority or replace existing bytes", async (t) => {
  const f = await adapter(t);
  const prior = f.io.writeSuccess;
  f.io.writeSuccess = async (value) => {
    writeFileSync(join(f.confirmationDirectory, "pending.json"), "retained");
    return prior(value);
  };
  await assert.rejects(
    () => confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io),
    /QA_CONFIRMATION_FAILED/,
  );
  assert.equal(readFileSync(join(f.confirmationDirectory, "pending.json"), "utf8"), "retained");
  assert.equal(existsSync(join(f.confirmationDirectory, "confirmation.json")), false);
  assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
});

test("default fetch adapter uses the same honest transport with no real network", async (t) => {
  const f = await adapter(t);
  t.mock.method(globalThis, "fetch", f.fetchImpl);
  const io = await confirmation.createQaConfirmationIo(
    { releaseId, confirmationId },
    { root: f.root, env: f.env, invoke: f.invoke, api: f.api },
  );
  await confirmation.executeQaConfirmation({ releaseId, confirmationId }, io);
  assert.equal(archive.readQaAcceptedArchive(f.common, f.current).accepted, true);
});
test("fsync failure leaves only pending/failure evidence and cannot become accepted", async (t) => {
  const f = await adapter(t);
  let calls = 0;
  const originalSync = fs.fsyncSync;
  t.mock.method(fs, "fsyncSync", (descriptor) => {
    if (++calls === archive.QA_CONFIRM_VALIDATORS.length + 2) throw new Error("offline fsync fault");
    return originalSync(descriptor);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  await assert.rejects(
    () => confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io),
    /QA_CONFIRMATION_FAILED/,
  );
  assert.equal(existsSync(join(f.confirmationDirectory, "pending.json")), true);
  assert.equal(existsSync(join(f.confirmationDirectory, "confirmation.json")), false);
  assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
});
for (const args of [
  [],
  ["--yes"],
  ["--release", "not-a-uuid", "--yes"],
  ["--target", "https://example.invalid", "--yes"],
])
  test("CLI rejects unsupported arguments without creating an adapter: " + JSON.stringify(args), () => {
    const result = spawnSync(
      process.execPath,
      [new URL("./landing-qa-confirm.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), ...args],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\[landing-qa-confirm\] FAIL/);
  });

for (const target of ["", "validator", "confirmation.json", "validator/landing-qa-confirm.mjs"])
  test("confirmation authority rejects symlink at " + (target || "confirmation directory"), async (t) => {
    const f = await adapter(t);
    await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
    const path = target ? join(f.confirmationDirectory, target) : f.confirmationDirectory;
    const retained = path + ".retained";
    cpSync(path, retained, { recursive: true });
    rmSync(path, { recursive: true });
    const isDirectory = target === "" || target === "validator";
    let destination = retained;
    if (process.platform === "win32" && !isDirectory) {
      destination += ".directory";
      mkdirSync(destination);
    }
    symlinkSync(destination, path, process.platform === "win32" || isDirectory ? "junction" : "file");
    assert.throws(() => archive.readQaAcceptedArchive(f.common, f.current));
  });

for (const failure of [false, true])
  test("confirmation isolates Wrangler archive cache when command " + (failure ? "fails" : "succeeds"), async (t) => {
    const f = await adapter(t, { wranglerCache: true, wranglerFailure: failure });
    const before = archive.readQaFirstFailure(f.common, releaseId);
    if (failure) await assert.rejects(confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io));
    else await confirmation.executeQaConfirmation({ releaseId, confirmationId }, f.io);
    const commands = f.commands.filter(({ command }) => command === process.execPath);
    assert.ok(commands.length > 0);
    for (const { args } of commands) {
      const config = args[args.indexOf("--config") + 1];
      assert.notEqual(dirname(config), join(f.directory, "artifact"));
      assert.equal(existsSync(dirname(config)), false, "Owned command directory must be cleaned");
    }
    assert.deepEqual(archive.readQaFirstFailure(f.common, releaseId), before);
  });

for (const failure of [false, true])
  test("release isolates Wrangler archive cache when command " + (failure ? "fails" : "succeeds"), async (t) => {
    const f = fixture(t);
    const secretFile = join(f.root, ".gstack", "offline-release.private.json");
    write(secretFile, { QA_ADMIN_TOKEN: "a".repeat(32), QA_RECEIVER_TOKEN: "b".repeat(32) });
    const identity = {
      sha,
      tree,
      prNumber: 334,
      releaseId: confirmationId,
      message: `commit=${sha} source=local-qa pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/334 release=${confirmationId}`,
    };
    const directory = join(f.common, "local-qa-releases", confirmationId);
    const configs = [];
    const invoke = (command, args) => {
      if (command === "git") return { status: 0, stdout: args[0] === "rev-parse" ? f.common : "" };
      assert.equal(command, process.execPath);
      assert.equal(args[1], "deploy");
      const config = args[args.indexOf("--config") + 1];
      configs.push(config);
      for (const file of ["worker.js", "wrangler.json"])
        assert.deepEqual(readFileSync(join(dirname(config), file)), readFileSync(join(directory, "artifact", file)));
      mkdirSync(join(dirname(config), ".wrangler", "tmp"), { recursive: true });
      writeFileSync(join(dirname(config), ".wrangler", "tmp", "owned-cache"), "offline CLI cache");
      return { status: failure ? 1 : 0, stdout: "offline-only upload stub" };
    };
    const io = await createQaReleaseIo(identity, f.proof, {
      root: f.root,
      invoke,
      env: {
        CLOUDFLARE_ACCOUNT_ID: account,
        CLOUDFLARE_API_TOKEN: "offline-only",
        QA_RELEASE_SECRETS_FILE: secretFile,
      },
    });
    await io.acquireLock();
    try {
      await io.prerequisites();
      const before = archive.readQaArchiveProof(directory);
      if (failure) await assert.rejects(io.upload());
      else await io.upload();
      assert.equal(configs.length, 1);
      assert.notEqual(dirname(configs[0]), join(directory, "artifact"));
      assert.equal(existsSync(dirname(configs[0])), false, "Owned command directory must be cleaned");
      assert.deepEqual(archive.readQaArchiveProof(directory), before);
    } finally {
      await io.releaseLock();
    }
  });
