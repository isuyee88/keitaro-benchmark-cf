import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  readdirSync,
  unlinkSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliveryProtocolSource, planDeliveryProtocol } from "../ci/do-lifecycle.mjs";
import { createAcceptedReaderFloor } from "./local-reader-floor.mjs";
import { createLocalDeployIo } from "./local-deploy.mjs";
import { confirmUploadedRelease, readTrackerUploadAuthority } from "./local-upload-confirmation-adapter.mjs";
import { fixtureInputs, fixtureIdentity } from "./local-fixture.mjs";
import { LOCAL_CAPABILITIES, REMOTE_CAPABILITIES } from "./fixture-stage-evidence.mjs";
import {
  canonical,
  digest,
  readJson,
  readOriginalArchive,
  validateOriginalUpload,
  assertConfirmationSnapshot,
  readConfirmedUpload,
  fileManifest,
} from "./local-upload-confirmation-evidence.mjs";

const id = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "tracker-confirm-")),
    common = join(root, "common"),
    releaseId = id(1),
    baselineRelease = id(2);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(common);
  const sha = "a".repeat(40),
    tree = "b".repeat(40),
    baseSha = "c".repeat(40),
    baseTree = "d".repeat(40),
    toolSha = "e".repeat(40),
    toolTree = "f".repeat(40),
    head = "1".repeat(40),
    toolHead = "2".repeat(40);
  const config = {
    name: "keitaro-benchmark-cf",
    vars: { LANDING_DELIVERY_PUBLISHER: "1" },
    migrations: [{ tag: "v3-click-context", new_sqlite_classes: ["ClickContextShard"] }],
    durable_objects: { bindings: [] },
    d1_databases: [{ binding: "DB", database_name: "keitaro-benchmark-db", database_id: id(10) }],
  };
  if (options.smoke)
    Object.assign(config, {
      compatibility_date: "2026-01-01",
      compatibility_flags: ["nodejs_compat"],
      durable_objects: { bindings: [{ name: "CTX", class_name: "ClickContextShard" }] },
    });
  writeFileSync(join(root, "wrangler.jsonc"), JSON.stringify(config));
  const protocolText = readFileSync(new URL("../../../shared/landing-delivery-release.ts", import.meta.url), "utf8"),
    healthText = readFileSync(new URL("../../../src/routes/health.ts", import.meta.url), "utf8"),
    source = deliveryProtocolSource(protocolText, healthText, config);
  const message = (s, pr, release) =>
    `commit=${s} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/${pr} release=${release}`;
  const previousRemote = {
    accountId: "a".repeat(32),
    workerName: config.name,
    migrationTag: "v3-click-context",
    versionId: id(3),
    deploymentId: id(4),
    versionTag: `gh-${baseSha}`,
    versionMessage: message(baseSha, 332, baselineRelease),
  };
  const expectedRemote = {
    ...previousRemote,
    versionId: id(5),
    deploymentId: id(6),
    versionTag: `gh-${sha}`,
    versionMessage: message(sha, 337, releaseId),
  };
  const deployment = {
    id: expectedRemote.deploymentId,
    versions: [{ version_id: expectedRemote.versionId, percentage: 100 }],
  };
  const resources = {
    script: { etag: "installed-script" },
    script_runtime: {
      migration_tag: "v3-click-context",
      compatibility_date: "2026-01-01",
      compatibility_flags: ["nodejs_compat"],
    },
    bindings: [
      { name: "CTX", type: "durable_object_namespace", namespace_id: id(11), class_name: "ClickContextShard" },
      { name: "DB", type: "d1", id: id(10) },
      ...(options.smoke
        ? [
            { name: "ENVIRONMENT", type: "plain_text", text: "prod" },
            { name: "LANDING_DELIVERY_PUBLISHER", type: "plain_text", text: "1" },
          ]
        : []),
    ],
  };
  const version = {
    id: expectedRemote.versionId,
    annotations: { "workers/tag": expectedRemote.versionTag, "workers/message": expectedRemote.versionMessage },
    resources,
  };
  const baselineVersion = {
    id: previousRemote.versionId,
    annotations: { "workers/tag": previousRemote.versionTag, "workers/message": previousRemote.versionMessage },
    resources: { ...structuredClone(resources), script: { etag: "baseline-script" } },
  };
  const health = {
    status: "ok",
    environment: "prod",
    db: "1.30.0",
    cloudflareVersion: { id: version.id, tag: expectedRemote.versionTag },
    landingDeliveryProtocol: source.protocol,
  };
  const snapshot = { remote: expectedRemote, deployment, version, baselineVersion, health };
  const files = [{ path: "worker/wrangler.json", sha256: "a".repeat(64), bytes: 10 }],
    artifactHash = digest(canonical(files));
  const proof = (s, tr, h, pr) => ({
    number: pr,
    mainSha: s,
    pr: { state: "MERGED", mergeCommit: { oid: s }, baseRefName: "main", headRefOid: h },
    local: { sha: h, statuses: [{ context: "local/preflight", state: "success" }] },
    trees: { head: tr, merge: tr },
    receipt: {
      version: 1,
      head: h,
      tree: tr,
      checks: ["lint", "typecheck", "unit", "scripts", "codex"].map((name) => ({ name, status: 0 })),
    },
    stage: {
      version: 1,
      mode: "local-remote",
      head: h,
      tree: tr,
      build: { status: 0, artifactSha256: artifactHash },
      bundle: { status: 0 },
      check: { sha256: "b".repeat(64) },
      business: {
        environment: "remote",
        sourceTree: tr,
        remoteBindings: true,
        mocked: false,
        base: "http://127.0.0.1:8798",
        evidenceSha256: "c".repeat(64),
        checks: [{ name: "readonly-confirmation-target", status: 0 }],
      },
    },
  });
  const historicalProof = { ...proof(sha, tree, head, 337), kind: "historical-merged", mergeSha: sha };
  delete historicalProof.mainSha;
  const localInputs = options.layered ? fixtureInputs(process.cwd()) : null;
  let fixtureArchive;
  if (localInputs) {
    const identity = fixtureIdentity(localInputs);
    const scope = {
      name: "development-tooling",
      baseHead: baseSha,
      changedPaths: ["ops/scripts/dev/local-upload-confirmation.mjs"],
    };
    const business = {
      base: "http://127.0.0.1:8811",
      environment: "local-fixture",
      sourceTree: tree,
      remoteBindings: false,
      mocked: false,
      certifiable: true,
      fixture: identity,
      scope,
      coverage: LOCAL_CAPABILITIES,
      checks: LOCAL_CAPABILITIES.map((name) => ({ name, status: 0 })),
    };
    const remote = {
      version: 1,
      status: 0,
      transport: "http-api",
      origin: "https://p.isuyee.com",
      readOnly: true,
      executesCandidate: false,
      deployed: { id: id(5), tag: `gh-${baseSha}`, schemaVersion: identity.schemaVersion },
      startedAt: "2026-11-27T00:00:00Z",
      finishedAt: "2026-11-27T00:00:01Z",
      coverage: REMOTE_CAPABILITIES,
      checks: REMOTE_CAPABILITIES.map((name) => ({ name, status: 0 })),
    };
    fixtureArchive = { business: JSON.stringify(business), remote: JSON.stringify(remote) };
    const script = (path) => ({ path, sha256: digest(readFileSync(path)) });
    historicalProof.stage = {
      ...historicalProof.stage,
      version: 2,
      mode: "local-fixture+remote-contract",
      scope,
      fixture: identity,
      check: script("ops/scripts/dev/local-fixture-check.mjs"),
      contract: script("ops/scripts/dev/remote-contract.mjs"),
      business: { ...business, evidenceSha256: digest(fixtureArchive.business) },
      remote: { ...remote, evidenceSha256: digest(fixtureArchive.remote) },
    };
  }
  const toolProof = proof(toolSha, toolTree, toolHead, 338);
  const floorDirectory = join(common, "local-releases", baselineRelease);
  mkdirSync(floorDirectory, { recursive: true });
  const floorProtocol = {
    schemaVersion: 1,
    candidateSha: baseSha,
    candidateTree: baseTree,
    source,
    previous: { reader: 1, publisher: 1 },
    candidate: source.protocol,
    rollbackAllowed: true,
  };
  const floorArtifact = {
    schemaVersion: 1,
    candidateSha: baseSha,
    candidateTree: baseTree,
    deliveryProtocol: source.protocol,
    artifactSha256: "f".repeat(64),
  };
  const floorCloudflare = {
    version_id: previousRemote.versionId,
    version_tag: previousRemote.versionTag,
    version_message: previousRemote.versionMessage,
    deployment_id: previousRemote.deploymentId,
  };
  const floorRelease = {
    ...floorCloudflare,
    status: "success",
    mode: "local",
    sha: baseSha,
    tree: baseTree,
    releaseId: baselineRelease,
    prNumber: 332,
    deliveryProtocol: {
      protocol: source.protocol,
      planSha256: digest(canonical(floorProtocol)),
      artifactSha256: floorArtifact.artifactSha256,
    },
  };
  const floorRecords = {
    "release.json": floorRelease,
    "verification.json": { status: "all-passed", passed: 8, failed: 0, skipped: 0 },
    "delivery-protocol-plan.json": floorProtocol,
    "do-lifecycle-artifact.json": floorArtifact,
    "cloudflare-release.json": floorCloudflare,
  };
  const put = (dir, name, value) => writeFileSync(join(dir, name), JSON.stringify(value) + "\n");
  for (const [name, value] of Object.entries(floorRecords)) put(floorDirectory, name, value);
  const floorEvidenceSha256 = digest(
    canonical({
      release: floorRelease,
      verification: floorRecords["verification.json"],
      protocolPlan: floorProtocol,
      artifact: floorArtifact,
      cloudflare: floorCloudflare,
    }),
  );
  const shared = { schemaVersion: 1, candidateSha: sha, candidateTree: tree };
  const plan = {
    ...shared,
    mode: "ordinary",
    rollbackAllowed: true,
    baseSha,
    baseTree,
    accountId: previousRemote.accountId,
    workerName: config.name,
    previousVersionId: previousRemote.versionId,
    previousDeploymentId: previousRemote.deploymentId,
    previousMigrationTag: "v3-click-context",
    candidateMigrationTag: "v3-click-context",
    lifecycleFingerprint: "d".repeat(64),
    baseLifecycleFingerprint: "d".repeat(64),
    deliveryProtocol: planDeliveryProtocol(source.protocol, source.protocol),
  };
  const recovery = { mode: "ordinary", rollbackAllowed: true, current: expectedRemote, action: "manual" };
  const originalRecords = {
    ...(fixtureArchive
      ? { "fixture-stage-archive.json": fixtureArchive, "local-source-evidence.json": historicalProof }
      : {}),
    "release.json": {
      mode: "local",
      status: "failure",
      sha,
      tree,
      prNumber: 337,
      releaseId,
      uploadAttempted: true,
      failedStep: "lifecycle-after-upload",
      errorCode: "LOCAL_RELEASE_STEP_FAILED",
      recovery,
    },
    "delivery-protocol-plan.json": {
      ...shared,
      source,
      previousSource: source,
      previous: source.protocol,
      candidate: source.protocol,
      previousVersionId: previousRemote.versionId,
      previousDeploymentId: previousRemote.deploymentId,
      floorEvidenceSha256,
    },
    "do-lifecycle-plan.json": plan,
    "do-lifecycle-before.json": { remote: previousRemote },
    "do-lifecycle-artifact.json": {
      ...shared,
      lifecycleFingerprint: plan.lifecycleFingerprint,
      files,
      deployConfigPath: files[0].path,
      artifactSha256: artifactHash,
      deliveryProtocol: source.protocol,
    },
    "do-lifecycle-recovery.json": recovery,
    "previous-deployment.json": {
      id: previousRemote.deploymentId,
      versions: [{ version_id: previousRemote.versionId, percentage: 100 }],
    },
    "upload-result.json": { completed: true, outputSha256: "e".repeat(64) },
  };
  const originalDirectory = join(common, "local-releases", releaseId);
  mkdirSync(originalDirectory, { recursive: true });
  for (const [name, value] of Object.entries(originalRecords)) put(originalDirectory, name, value);
  const calls = [],
    revoked = { id: previousRemote.deploymentId, resource_role: "production", revoked_at: "2026-11-14T00:00:00Z" },
    active = {
      id: expectedRemote.deploymentId,
      resource_role: "production",
      worker_version_id: version.id,
      worker_version_tag: expectedRemote.versionTag,
      release_message: expectedRemote.versionMessage,
      evidence: `deployment:${expectedRemote.deploymentId}`,
      revoked_at: null,
    };
  let inserted = false,
    failed = false;
  const strictNames = [
    "health",
    "spa-deeplink",
    "static-asset",
    "anon-401",
    "login",
    "me",
    "conversions-authed",
    "click-302",
  ];
  const strictOutput =
    strictNames.map((n) => `[prod-verify] ✅ ${n} — ok`).join("\n") +
    "\n[prod-verify] PASS — passed=8 failed=0 skipped=0\n";
  const invoke = (program, args, opts) => {
    calls.push({ program, args });
    if (program === "git") {
      let stdout = "";
      if (localInputs && args[0] === "ls-tree")
        stdout = localInputs.migrations.map((m) => "migrations/" + m.name).join("\n");
      else if (localInputs && args[0] === "rev-parse" && args[1] === `${head}^{tree}`) stdout = tree;
      else if (localInputs && args[0] === "show" && args[1].startsWith(tree + ":"))
        stdout = readFileSync(args[1].slice(41), "utf8");
      else if (args[0] === "status") stdout = options.dirty ? " M bad" : "";
      else if (args[0] === "rev-parse")
        stdout = args[1] === "--git-common-dir" ? common : args[1].includes("tree") ? toolTree : toolSha;
      else if (args[0] === "diff") stdout = options.badPath ?? "ops/scripts/dev/local-upload-confirmation.mjs";
      else if (args[0] === "show")
        stdout = args[1].endsWith("wrangler.jsonc")
          ? JSON.stringify(config)
          : args[1].endsWith("shared/landing-delivery-release.ts")
            ? protocolText
            : args[1].endsWith("src/routes/health.ts")
              ? healthText
              : "module-source\n";
      return { status: 0, stdout };
    }
    const result = (value) => ({ status: 0, stdout: JSON.stringify(value) });
    if (String(args[0]).includes("prod-verify")) return { status: 0, stdout: options.strictOutput ?? strictOutput };
    const a = args.slice(1);
    if (a[0] === "deployments") return result(deployment);
    if (a[0] === "versions") return result(a[2] === previousRemote.versionId ? baselineVersion : version);
    if (a[0] === "d1") {
      const sql = a[a.indexOf("--command") + 1];
      if (sql.startsWith("INSERT")) {
        inserted = true;
        if (options.insertUnknown && !failed) {
          failed = true;
          return { status: 1, stderr: "ETIMEDOUT secret" };
        }
        return result([{ success: true, meta: { changes: 1 }, results: [] }]);
      }
      return result([{ success: true, results: [revoked, ...(inserted ? [active] : [])] }]);
    }
    throw Error("unexpected mocked operation " + args.join(" "));
  };
  const env = {
    RELEASE_VERIFICATION_PROFILE: "strict-eight",
    CLOUDFLARE_ACCOUNT_ID: previousRemote.accountId,
    CLOUDFLARE_API_TOKEN: "test-only",
    AUTH_VARS_FILE: "auth.vars",
    SMOKE_CLICK_FIXTURE_FILE: "fixture.json",
    PROXY_URL: "",
  };
  if (options.smoke) delete env.RELEASE_VERIFICATION_PROFILE;
  writeFileSync(join(root, "auth.vars"), "ADMIN_USERNAME=local\nADMIN_PASSWORD=fixture-only\n");
  writeFileSync(
    join(root, "fixture.json"),
    JSON.stringify({ campaignId: "22", flowId: "1", offerId: "23", expectedLocationOrigin: "https://example.com" }),
  );
  const fetchImpl = async (url) => ({
    status: 200,
    json: async () =>
      String(url).includes("api.cloudflare.com")
        ? { success: true, result: { default_environment: { script: { migration_tag: "v3-click-context" } } } }
        : health,
  });
  const settings = {
    root,
    env,
    invoke,
    fetchImpl,
    api: () => ({ object: { sha: toolSha } }),
    historicalEvidence: () => historicalProof,
    toolEvidence: () => toolProof,
  };
  const gitRead = (args, trim = true) => {
    const value = invoke("git", args).stdout;
    return trim ? value.trim() : value;
  };
  const sourceProtocol = () => source,
    acceptedReaderFloor = createAcceptedReaderFloor({ common, sourceProtocol, readJson, gitRead });
  const authority = () => readConfirmedUpload({ common, releaseId, sourceProtocol, acceptedReaderFloor, gitRead });
  return {
    root,
    common,
    releaseId,
    sha,
    tree,
    baseSha,
    baseTree,
    toolSha,
    toolTree,
    source,
    previousRemote,
    expectedRemote,
    snapshot,
    originalDirectory,
    originalRecords,
    historicalProof,
    toolProof,
    floorEvidenceSha256,
    floorDirectory,
    settings,
    calls,
    authority,
    put,
    acceptedReaderFloor,
    gitRead,
    strictOutput,
    confirmationDirectory: join(common, "local-upload-confirmations", releaseId),
  };
}

test("v2 upload confirmation seals fixture bytes and revalidates source on every authority read", async (t) => {
  const f = fixture(t, { layered: true });
  const original = readOriginalArchive(f.common, f.releaseId);
  const input = {
    original,
    historicalProof: f.historicalProof,
    source: f.source,
    previousSource: f.source,
    floorEvidenceSha256: f.floorEvidenceSha256,
    gitRead: f.gitRead,
  };
  assert.equal(validateOriginalUpload(input).installed.sha, f.sha);
  assert.throws(
    () =>
      validateOriginalUpload({
        ...input,
        gitRead: (a) =>
          a[0] === "show" && a[1].endsWith("ops/fixtures/local-development.sql") ? "tampered" : f.gitRead(a, false),
      }),
    /differs/,
  );
  const result = await confirmUploadedRelease({ releaseId: f.releaseId }, f.settings);
  assert.equal(result.kind, "confirmed-upload");
  assert.ok(result.context.originalFiles.some((p) => p.path === "fixture-stage-archive.json"));
  assert.ok(result.context.authorityFiles.some((p) => p.path === "ops/scripts/dev/fixture-stage-evidence.mjs"));
  assert.equal(f.authority().kind, "confirmed-upload");
  f.put(f.originalDirectory, "fixture-stage-archive.json", { business: "{}", remote: "{}" });
  assert.throws(f.authority, /original_archive_bytes/);
});

test("v2 upload confirmation rejects a missing fixture archive before effects", async (t) => {
  const f = fixture(t, { layered: true });
  unlinkSync(join(f.originalDirectory, "fixture-stage-archive.json"));
  await assert.rejects(confirmUploadedRelease({ releaseId: f.releaseId }, f.settings), /Fixture release archive/);
  assert.equal(
    f.calls.some((c) => c.args[0].includes("prod-verify")),
    false,
  );
});

test("real adapter confirms once without rewriting failure or invoking deploy, migration, rollback or revoke", async (t) => {
  const f = fixture(t),
    before = readOriginalArchive(f.common, f.releaseId);
  const value = await confirmUploadedRelease({ releaseId: f.releaseId }, f.settings);
  assert.equal(value.kind, "confirmed-upload");
  assert.deepEqual(readOriginalArchive(f.common, f.releaseId), before);
  assert.equal(f.calls.filter((c) => c.args[0].includes("prod-verify")).length, 1);
  const sql = f.calls.filter((c) => c.args[1] === "d1").map((c) => c.args[c.args.indexOf("--command") + 1]);
  assert.equal(sql.filter((s) => s.startsWith("INSERT")).length, 1);
  assert.ok(sql.every((s) => s.startsWith("SELECT") || s.startsWith("INSERT")));
  assert.ok(!f.calls.some((c) => ["deploy", "rollback"].includes(c.args[1])));
  assert.equal(existsSync(join(f.common, "local-release.lock")), false);
  assert.equal(f.authority().kind, "confirmed-upload");
  assert.equal(
    readTrackerUploadAuthority({ root: f.root, releaseId: f.releaseId, invoke: f.settings.invoke }).kind,
    "confirmed-upload",
  );
  const future = { baseSha: f.sha, baseTree: f.tree };
  assert.match(f.acceptedReaderFloor(future, f.expectedRemote, f.source), /^[a-f0-9]{64}$/);
});
test("unknown insert permits read-only observe without replaying strict click or insert", async (t) => {
  const f = fixture(t, { insertUnknown: true });
  await assert.rejects(confirmUploadedRelease({ releaseId: f.releaseId }, f.settings));
  assert.throws(f.authority);
  const events = readdirSync(f.confirmationDirectory)
    .filter((n) => n.endsWith("-failed.json"))
    .map((n) => readJson(join(f.confirmationDirectory, n)));
  assert.equal(events.at(-1).data.captureMayBeActive, true);
  assert.equal(
    (await confirmUploadedRelease({ releaseId: f.releaseId, observe: true }, f.settings)).kind,
    "confirmed-upload",
  );
  assert.equal(f.calls.filter((c) => c.args[0].includes("prod-verify")).length, 1);
  assert.equal(f.calls.filter((c) => c.args.some((a) => String(a).startsWith("INSERT"))).length, 1);
  await assert.rejects(confirmUploadedRelease({ releaseId: f.releaseId }, f.settings), /already_attempted/);
});

test("default smoke confirms with no auth/fixture or business command and preserves original bytes", async (t) => {
  const f = fixture(t, { smoke: true }),
    before = readOriginalArchive(f.common, f.releaseId);
  delete f.settings.env.AUTH_VARS_FILE;
  delete f.settings.env.SMOKE_CLICK_FIXTURE_FILE;
  await confirmUploadedRelease({ releaseId: f.releaseId }, f.settings);
  assert.deepEqual(readOriginalArchive(f.common, f.releaseId), before);
  assert.ok(!f.calls.some((c) => c.program !== "git" && String(c.args[0]).includes("prod-verify")));
  const context = readJson(join(f.confirmationDirectory, "context.json"));
  assert.equal(context.verificationProfile, "deployment-smoke");
  assert.deepEqual(Object.keys(context.strictInputs).sort(), ["credentialSha256", "profile"]);
  assert.equal(f.authority().kind, "confirmed-upload");
  assert.match(
    f.acceptedReaderFloor({ baseSha: f.sha, baseTree: f.tree }, f.expectedRemote, f.source),
    /^[a-f0-9]{64}$/,
  );
});

test("smoke observe after unknown insert never repeats verification or mutation", async (t) => {
  const f = fixture(t, { smoke: true, insertUnknown: true });
  delete f.settings.env.AUTH_VARS_FILE;
  delete f.settings.env.SMOKE_CLICK_FIXTURE_FILE;
  await assert.rejects(confirmUploadedRelease({ releaseId: f.releaseId }, f.settings));
  const before = f.calls
    .filter((c) => c.args[1] === "d1")
    .map((c) => c.args[c.args.indexOf("--command") + 1])
    .filter((sql) => sql.startsWith("INSERT")).length;
  await confirmUploadedRelease({ releaseId: f.releaseId, observe: true }, f.settings);
  const after = f.calls
    .filter((c) => c.args[1] === "d1")
    .map((c) => c.args[c.args.indexOf("--command") + 1])
    .filter((sql) => sql.startsWith("INSERT")).length;
  assert.equal(before, 1);
  assert.equal(after, 1);
  assert.ok(!f.calls.some((c) => c.program !== "git" && String(c.args[0]).includes("prod-verify")));
  assert.equal(f.authority().kind, "confirmed-upload");
});
for (const [name, options] of Object.entries({
  dirty: { dirty: true },
  business: { badPath: "src/routes/click.ts" },
  strict: { strictOutput: "[prod-verify] PASS — passed=8 failed=0 skipped=0" },
}))
  test("blocks " + name + " without capture insert", async (t) => {
    const f = fixture(t, options);
    await assert.rejects(confirmUploadedRelease({ releaseId: f.releaseId }, f.settings));
    assert.equal(
      f.calls.some((c) => c.args.some((a) => String(a).startsWith("INSERT"))),
      false,
    );
    assert.throws(f.authority);
  });
test("observe requires a prior attempt and never creates one", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    confirmUploadedRelease({ releaseId: f.releaseId, observe: true }, f.settings),
    /without_attempt/,
  );
  assert.equal(existsSync(f.confirmationDirectory), false);
});
test("original upload validator rejects changed identity, artifacts, source or accepted baseline", (t) => {
  const f = fixture(t),
    original = readOriginalArchive(f.common, f.releaseId),
    input = {
      original,
      historicalProof: f.historicalProof,
      source: f.source,
      previousSource: f.source,
      floorEvidenceSha256: f.floorEvidenceSha256,
    };
  assert.equal(validateOriginalUpload(input).installed.sha, f.sha);
  for (const mutate of [
    (r) => (r["release.json"].status = "success"),
    (r) => (r["release.json"].evidenceMode = "bypass"),
    (r) => (r["release.json"].failedStep = "upload"),
    (r) => (r["upload-result.json"].completed = false),
    (r) => (r["do-lifecycle-plan.json"].baseLifecycleFingerprint = "0".repeat(64)),
    (r) => (r["do-lifecycle-artifact.json"].artifactSha256 = "0".repeat(64)),
    (r) => (r["do-lifecycle-artifact.json"].files[0].path = "../escape"),
    (r) => (r["do-lifecycle-plan.json"].candidateSha = "0".repeat(40)),
    (r) => (r["delivery-protocol-plan.json"].source.protocol.publisher = 2),
  ]) {
    const copy = structuredClone(original);
    mutate(copy.records);
    assert.throws(() => validateOriginalUpload({ ...input, original: copy }));
  }
  assert.throws(() => validateOriginalUpload({ ...input, floorEvidenceSha256: "0".repeat(64) }));
  assert.throws(() => validateOriginalUpload({ ...input, historicalProof: { ...f.historicalProof, number: 1 } }));
});
test("fresh snapshot rejects split version, resource, health, namespace and protocol drift", (t) => {
  const f = fixture(t),
    context = { expectedRemote: f.expectedRemote, previousRemote: f.previousRemote, source: f.source };
  assertConfirmationSnapshot(f.snapshot, context);
  for (const mutate of [
    (s) => (s.remote.deploymentId = id(100)),
    (s) => (s.deployment.versions[0].percentage = 99),
    (s) => (s.version.id = id(100)),
    (s) => (s.version.annotations["workers/message"] = "wrong"),
    (s) => (s.health.status = "degraded"),
    (s) => (s.health.landingDeliveryProtocol.reader = 1),
    (s) => (s.version.resources.bindings[0].namespace_id = id(100)),
    (s) => (s.version.resources.script_runtime.migration_tag = "v4"),
    (s) => (s.baselineVersion.id = id(100)),
    (s) => {
      s.version.resources.bindings[0].namespace_id = "";
      s.baselineVersion.resources.bindings[0].namespace_id = "";
    },
  ]) {
    const copy = structuredClone(f.snapshot);
    mutate(copy);
    assert.throws(() => assertConfirmationSnapshot(copy, context));
  }
});
test("authority rejects missing index, altered archive, proof, script, manifest and event chain", async (t) => {
  const f = fixture(t);
  await confirmUploadedRelease({ releaseId: f.releaseId }, f.settings);
  const indexPath = join(f.common, "local-upload-confirmed-deployments", `${f.expectedRemote.deploymentId}.json`),
    bytes = readFileSync(indexPath);
  unlinkSync(indexPath);
  assert.throws(f.authority);
  writeFileSync(indexPath, bytes);
  for (const path of [
    join(f.originalDirectory, "release.json"),
    join(f.confirmationDirectory, "tool-proof.json"),
    join(f.confirmationDirectory, "strict-output.txt"),
    join(
      f.confirmationDirectory,
      readdirSync(f.confirmationDirectory).find((n) => n.endsWith("-strict-passed.json")),
    ),
  ]) {
    const prior = readFileSync(path);
    writeFileSync(path, "{}");
    assert.throws(f.authority);
    writeFileSync(path, prior);
  }
  assert.throws(() => fileManifest(f.confirmationDirectory, ["../escape"]));
  const floorPath = join(f.floorDirectory, "verification.json"),
    old = readFileSync(floorPath);
  writeFileSync(floorPath, '{"status":"all-passed","passed":7,"failed":0,"skipped":1}');
  assert.throws(f.authority);
  writeFileSync(floorPath, old);
  assert.equal(f.authority().kind, "confirmed-upload");
});
test("index publication failure never grants authority and observe seals without replay", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    confirmUploadedRelease(
      { releaseId: f.releaseId },
      {
        ...f.settings,
        writeAuthority: () => {
          throw Error("fsync failure");
        },
      },
    ),
    /fsync failure/,
  );
  assert.throws(f.authority);
  assert.equal(
    (await confirmUploadedRelease({ releaseId: f.releaseId, observe: true }, f.settings)).kind,
    "confirmed-upload",
  );
  assert.equal(f.calls.filter((c) => c.args[0].includes("prod-verify")).length, 1);
  assert.equal(f.calls.filter((c) => c.args.some((a) => String(a).startsWith("INSERT"))).length, 1);
});
test("existing accepted confirmation remains immutable across repeated observe", async (t) => {
  const f = fixture(t);
  const first = await confirmUploadedRelease({ releaseId: f.releaseId }, f.settings),
    indexPath = join(f.common, "local-upload-confirmed-deployments", `${f.expectedRemote.deploymentId}.json`),
    bytes = readFileSync(indexPath);
  assert.equal(
    (await confirmUploadedRelease({ releaseId: f.releaseId, observe: true }, f.settings)).evidenceSha256,
    first.evidenceSha256,
  );
  assert.deepEqual(readFileSync(indexPath), bytes);
});
test("fresh read-only authority rechecks actual Git source bytes and exact controller diff", async (t) => {
  const f = fixture(t);
  await confirmUploadedRelease({ releaseId: f.releaseId }, f.settings);
  assert.throws(
    () =>
      readTrackerUploadAuthority({
        root: f.root,
        releaseId: f.releaseId,
        invoke: (program, args, ...rest) =>
          program === "git" && args[0] === "show" && args[1].endsWith("local-reader-floor.mjs")
            ? { status: 0, stdout: "changed" }
            : f.settings.invoke(program, args, ...rest),
      }),
    /source_bytes/,
  );
  assert.throws(
    () =>
      readTrackerUploadAuthority({
        root: f.root,
        releaseId: f.releaseId,
        invoke: (program, args, ...rest) =>
          program === "git" && args[0] === "diff"
            ? { status: 0, stdout: "src/routes/click.ts" }
            : f.settings.invoke(program, args, ...rest),
      }),
    /ops_only/,
  );
});
test("seal rechecks checkout and hashes strict auth and fixture inputs before authority", async (t) => {
  for (const kind of ["checkout", "auth", "fixture"]) {
    const f = fixture(t),
      invoke = f.settings.invoke;
    let inserted = false,
      statusAfterInsert = 0;
    const settings = {
      ...f.settings,
      invoke: (program, args, opts) => {
        const result = invoke(program, args, opts);
        if (args.some((a) => String(a).startsWith("INSERT"))) {
          inserted = true;
          if (kind !== "checkout")
            writeFileSync(join(f.root, kind === "auth" ? "auth.vars" : "fixture.json"), "changed");
        }
        if (inserted && program === "git" && args[0] === "status" && ++statusAfterInsert === 2 && kind === "checkout")
          return { status: 0, stdout: " M changed" };
        return result;
      },
    };
    await assert.rejects(confirmUploadedRelease({ releaseId: f.releaseId }, settings), /dirty_checkout|inputs_changed/);
    assert.throws(f.authority);
    assert.equal(f.calls.filter((c) => c.args.some((a) => String(a).startsWith("INSERT"))).length, 1);
  }
});
test("original and confirmation archive readers reject directory junctions including authority indices", async (t) => {
  const f = fixture(t);
  await confirmUploadedRelease({ releaseId: f.releaseId }, f.settings);
  for (const path of [
    f.originalDirectory,
    f.confirmationDirectory,
    join(f.common, "local-upload-confirmed-deployments"),
  ]) {
    const moved = path + "-real";
    renameSync(path, moved);
    symlinkSync(moved, path, "junction");
    assert.throws(f.authority, /symlink_path/);
    // 跨平台：此 symlink 以 "junction" 类型创建（Windows 概念），在 WSL/Linux 下
    // rmSync(path) 无选项会把它当目录解析而 ERR_FS_EISDIR；recursive+force 对 symlink
    // 用 lstat 语义直接 unlink，不会递归进 moved 真实目录，和第 40 行清理写法一致。
    rmSync(path, { recursive: true, force: true });
    renameSync(moved, path);
  }
});
test("confirmed-upload remains a valid floor after a guarded future rollback with its new deployment", async (t) => {
  const f = fixture(t, { smoke: true });
  await confirmUploadedRelease({ releaseId: f.releaseId }, f.settings);
  const nextId = id(20),
    restored = { ...f.expectedRemote, deploymentId: id(21) },
    directory = join(f.common, "local-releases", nextId);
  mkdirSync(directory);
  const identity = {
    sha: f.toolSha,
    tree: f.toolTree,
    prNumber: 339,
    releaseId: nextId,
    message: `commit=${f.toolSha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/339 release=${nextId}`,
  };
  const plan = {
    ...f.originalRecords["do-lifecycle-plan.json"],
    baseSha: f.sha,
    baseTree: f.tree,
    candidateSha: identity.sha,
    candidateTree: identity.tree,
    previousVersionId: f.expectedRemote.versionId,
    previousDeploymentId: f.expectedRemote.deploymentId,
    previousVersionTag: f.expectedRemote.versionTag,
  };
  const protocol = {
    schemaVersion: 1,
    candidateSha: identity.sha,
    candidateTree: identity.tree,
    previousVersionId: plan.previousVersionId,
    previousDeploymentId: plan.previousDeploymentId,
    previousVersionTag: plan.previousVersionTag,
    source: f.source,
    previousSource: f.source,
    previous: f.source.protocol,
    candidate: f.source.protocol,
    floorEvidenceSha256: f.authority().evidenceSha256,
  };
  const recovery = {
    mode: "ordinary",
    rollbackAllowed: true,
    previousVersionId: plan.previousVersionId,
    previousMigrationTag: plan.previousMigrationTag,
    candidateMigrationTag: plan.candidateMigrationTag,
    current: {
      ...f.expectedRemote,
      versionId: id(22),
      deploymentId: id(23),
      versionTag: "gh-" + identity.sha,
      versionMessage: identity.message,
    },
    action: "rollback",
  };
  const failed = {
    ...identity,
    mode: "local",
    status: "failure",
    uploadAttempted: true,
    recovery: { ...recovery, rollback: "confirmed" },
  };
  for (const [name, value] of Object.entries({
    "release.json": failed,
    "do-lifecycle-plan.json": plan,
    "delivery-protocol-plan.json": protocol,
    "do-lifecycle-recovery.json": recovery,
    "do-lifecycle-before.json": { remote: f.expectedRemote },
  }))
    f.put(directory, name, value);
  const deployment = { id: restored.deploymentId, versions: [{ version_id: restored.versionId, percentage: 100 }] };
  const invoke = (program, args, opts) =>
    args[1] === "deployments"
      ? { status: 0, stdout: JSON.stringify(deployment) }
      : f.settings.invoke(program, args, opts);
  const io = createLocalDeployIo({ identity, proof: f.toolProof, ...f.settings, invoke });
  await io.confirmRollback({ id: f.expectedRemote.deploymentId, versions: deployment.versions });
  const restoration = readJson(join(directory, "rollback-protocol.json"));
  assert.equal(restoration.floorKind, "confirmed-upload");
  assert.equal(restoration.successfulFloorSha256, f.authority().evidenceSha256);
  assert.match(f.acceptedReaderFloor({ baseSha: f.sha, baseTree: f.tree }, restored, f.source), /^[a-f0-9]{64}$/);
  assert.equal(existsSync(join(f.originalDirectory, "verification.json")), false);
  assert.equal(existsSync(join(f.originalDirectory, "cloudflare-release.json")), false);
  for (const patch of [{ floorKind: "successful-release" }, { successfulFloorSha256: "0".repeat(64) }]) {
    const changed = { ...restoration, ...patch };
    f.put(directory, "rollback-protocol.json", changed);
    f.put(join(f.common, "local-release-restorations"), restored.deploymentId + ".json", {
      schemaVersion: 1,
      releaseId: nextId,
      proofSha256: digest(canonical(changed)),
    });
    assert.throws(() => f.acceptedReaderFloor({ baseSha: f.sha, baseTree: f.tree }, restored, f.source));
  }
});
